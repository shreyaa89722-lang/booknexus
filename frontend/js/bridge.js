/**
 * BookNexus Full-Stack Integration Bridge
 * Connects Frontend UI to Express API (port 5000), MongoDB Database, and Hardhat Blockchain
 */
(function () {
  if (window.__bridgeLoaded) return;
  window.__bridgeLoaded = true;
  console.log('🚀 Initializing BookNexus Full-Stack Bridge...');

  const isFile = window.location.protocol === "file:";
  const isLocal = isFile || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  const staticDevPorts = new Set(["5500", "5501", "5173", "4173"]);
  const API_BASE = window.API_BASE || (isFile ? "http://localhost:5000/api" : (isLocal && staticDevPorts.has(window.location.port) ? "http://localhost:5000/api" : "/api"));
  let authToken = localStorage.getItem("booknexus_token") || "";
  const ONBOARDING_TOKEN_KEY = "booknexus_onboarding_token";
  const ONBOARDING_DRAFT_KEY = "booknexus_onboarding_draft";

  function setOnboardingToken(token) {
    const val = String(token || "").trim();
    window.__onboardingToken = val;
    try {
      if (val) sessionStorage.setItem(ONBOARDING_TOKEN_KEY, val);
      else sessionStorage.removeItem(ONBOARDING_TOKEN_KEY);
      localStorage.removeItem(ONBOARDING_TOKEN_KEY);
    } catch (e) { }
  }

  function getOnboardingToken() {
    try {
      return window.__onboardingToken || sessionStorage.getItem(ONBOARDING_TOKEN_KEY) || "";
    } catch (e) {
      return window.__onboardingToken || "";
    }
  }

  function saveOnboardingDraft(partial) {
    try {
      const existing = JSON.parse(sessionStorage.getItem(ONBOARDING_DRAFT_KEY) || "{}") || {};
      sessionStorage.setItem(ONBOARDING_DRAFT_KEY, JSON.stringify(Object.assign({}, existing, partial)));
    } catch (e) { }
  }

  function getOnboardingDraft() {
    try {
      return JSON.parse(sessionStorage.getItem(ONBOARDING_DRAFT_KEY) || "null");
    } catch (e) {
      return null;
    }
  }

  function clearOnboardingState() {
    setOnboardingToken("");
    window.__googleOnboardingData = null;
    window.__emailRegistrationData = null;
    try { sessionStorage.removeItem(ONBOARDING_DRAFT_KEY); } catch (e) { }
  }

  function decodeJwtPayloadClient(token) {
    try {
      const parts = String(token || "").split(".");
      if (parts.length !== 3) return null;
      const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(b64));
    } catch (e) {
      return null;
    }
  }

  function escapeHtml(value) {
    if (typeof window !== "undefined" && typeof window.nxEscapeHtml === "function") {
      return window.nxEscapeHtml(value);
    }
    if (value === null || value === undefined) return "";
    return String(value).replace(/[&<>"']/g, function (ch) {
      return (
        ch === "&" ? "&amp;" :
        ch === "<" ? "&lt;" :
        ch === ">" ? "&gt;" :
        ch === '"' ? "&quot;" :
        "&#39;"
      );
    });
  }

  function sanitizeEmailHtml(rawHtml) {
    return String(rawHtml || "")
      .replace(/<\s*(script|iframe|object|embed|svg|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
      .replace(/<\s*(script|iframe|object|embed|svg)[^>]*\/?>/gi, "")
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/javascript\s*:/gi, "");
  }

  function resetClientToGuestState() {
    authToken = null;
    clearOnboardingState();
    localStorage.removeItem('booknexus_token');
    localStorage.removeItem('bookhive_token');
    localStorage.removeItem('currentUser');
    localStorage.removeItem('booknexus_user');
    localStorage.removeItem('bookhive_user');
    try { sessionStorage.clear(); } catch (e) { }
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try { window.google.accounts.id.disableAutoSelect(); } catch (e) { }
    }
    if (document && document.body && document.body.classList) {
      document.body.classList.add('nx-guest');
    }
    currentUser = {
      name: "Guest Student",
      rollNo: "",
      email: "",
      dept: "",
      year: "",
      phone: "",
      anonId: "Guest"
    };
    window.currentUser = currentUser;
    window.bnSessionUser = null;
    window.currentRole = 'student';

    const aLbl = document.getElementById('userAuthLabel');
    if (aLbl) aLbl.textContent = 'Sign In';
    const aBtn = document.getElementById('userAuthBtn');
    if (aBtn) aBtn.setAttribute('onclick', "openModal('authModal')");
    const pBtn = document.getElementById('profileBtn');
    if (pBtn) {
      const span = pBtn.querySelector('span:not(.material-symbols-outlined)');
      if (span) span.textContent = 'Profile';
    }

    liveRentals = [];
    liveTransactions = [];
    window.transactionsList = [];
    if (typeof clearDashboardUi === 'function') {
      try { clearDashboardUi(); } catch (e) { }
    }
    if (typeof setUserRole === 'function') {
      try { setUserRole('student'); } catch (e) { }
    }
    if (typeof switchNav === 'function') {
      try { switchNav('home'); } catch (e) { }
    }
    if (typeof renderNavLinks === 'function') {
      try { renderNavLinks(); } catch (e) { }
    }
  }

  // Roster and student identity come strictly from the backend API.
  const REAL_STUDENTS = [];
  const COLLEGE_RECORDS = {};

  const STUDENT_BY_USN = {};
  const STUDENT_BY_EMAIL = {};
  REAL_STUDENTS.forEach(s => {
    STUDENT_BY_USN[s.rollNo.toUpperCase()] = s;
    if (s.email) STUDENT_BY_EMAIL[s.email.toLowerCase()] = s;
  });


  window.REAL_STUDENTS = REAL_STUDENTS;
  window.COLLEGE_RECORDS = COLLEGE_RECORDS;
  window.API_BASE = API_BASE;

  function setupRealData() {
    try {
      if (typeof librarianStudentsList !== 'undefined' && Array.isArray(librarianStudentsList)) {
        // Prepend our real 68 students
        REAL_STUDENTS.forEach(rs => {
          if (!librarianStudentsList.some(s => s.rollNo === rs.rollNo)) {
            librarianStudentsList.push(rs);
          }
        });
        console.log('✅ Loaded ' + REAL_STUDENTS.length + ' real college students into directory.');
      }

      if (typeof NX_COLLEGE !== 'undefined') {
        Object.assign(NX_COLLEGE, COLLEGE_RECORDS);
      }

      // Production auth modal: clean interface without demo chips
      const chipsEl = document.getElementById('nxaChips');
      if (chipsEl) {
        chipsEl.innerHTML = '';
        chipsEl.style.display = 'none';
      }

      // Live USN input listeners: clear any missing errors
      ['nxlUsn', 'siUsn', 'suUsn', 'fpUsn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
          el.addEventListener('input', () => {
            const errEl = document.getElementById(id + 'E');
            if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
            el.removeAttribute('aria-invalid');
          });
        }
      });

      if (typeof renderHomeHero === 'function') renderHomeHero();
      if (typeof renderHomeShelf === 'function') renderHomeShelf();
      if (typeof gxRender === 'function') gxRender();

      syncBackendBooks();
    } catch (err) {
      console.warn('⚠️ setupRealData notice:', err.message);
    }
  }

  async function syncBackendBooks() {
    try {
      const res = await fetch(`${API_BASE}/books`);
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.success && Array.isArray(data.data) && data.data.length > 0) {
        console.log(`✅ Synced ${data.data.length} books from MongoDB backend.`);
        let nextNumericId = 10000;
        data.data.forEach(bb => {
          const exists = booksData.some(b => b.title.toLowerCase() === bb.title.toLowerCase());
          if (!exists) {
            nextNumericId++;
            booksData.unshift({
              id: nextNumericId,
              backendId: bb._id,
              mongoId: bb._id,
              title: bb.title,
              author: bb.author,
              genre: bb.genre ? bb.genre.toLowerCase().replace(/\s+/g, '-') : 'cs',
              genreLabel: bb.genre || 'Computer Science',
              type: bb.listingType === 'p2p' ? 'rent' : 'library',
              price: bb.listingType === 'p2p' ? `₹${bb.rentalPricePerWeek || 50}/wk` : 'Free (Library)',
              numericPrice: bb.rentalPricePerWeek || 0,
              available: bb.availability === 'available',
              totalCopies: 5,
              availableCopies: bb.availability === 'available' ? 5 : 0,
              description: bb.description || 'University academic textbook.',
              location: 'Main Campus Central Library Desk',
              condition: bb.condition || 'good',
              demand: 15,
              cover: bb.coverUrl || (typeof window.bnxCoverArt === 'function' ? window.bnxCoverArt({ title: bb.title, author: bb.author, genre: bb.genre }) : ('data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 300 450\'%3E%3Crect width=\'300\' height=\'450\' fill=\'%2346282A\'/ %3E%3Ctext x=\'150\' y=\'225\' text-anchor=\'middle\' fill=\'%23FBF1E6\' font-size=\'18\'%3E' + encodeURIComponent(bb.title) + '%3C/text%3E%3C/svg%3E'))
            });
          }
        });
        if (typeof renderBookGrid === 'function') renderBookGrid();
        if (typeof renderHomeStats === 'function') renderHomeStats();
        if (typeof renderHomeHero === 'function') renderHomeHero();
        if (typeof renderHomeShelf === 'function') renderHomeShelf();
        if (typeof gxRender === 'function') gxRender();
      }
    } catch (err) {
      console.warn('Backend books sync unavailable, using cached catalog:', err.message);
    }
  }

  function hookAuth() {
    // Authentication uses live backend API endpoints; do not seed local demo credentials or password hashes.
    const origOpenModal = window.openModal;
    window.openModal = function (id) {
      const res = origOpenModal ? origOpenModal.apply(this, arguments) : undefined;
      if (id === 'authModal' && !window.__openingCreateAccount) {
        setTimeout(() => {
          if (!window.__openingCreateAccount && typeof window.nxaView === 'function') {
            window.nxaView('ch');
          }
        }, 10);
      }
      return res;
    };

    window.openCreateAccount = function (email) {
      window.__openingCreateAccount = true;
      if (typeof origOpenModal === 'function') origOpenModal('authModal');
      else if (typeof window.openModal === 'function') window.openModal('authModal');
      setTimeout(() => {
        const em = email || '';
        const nwEm = document.getElementById('nxlNwEm');
        if (nwEm) {
          nwEm.textContent = em;
          if (nwEm.parentElement) nwEm.parentElement.hidden = !em;
        }

        const emInput = document.getElementById('nxlEmail');
        if (emInput && em) {
          emInput.value = em;
        }

        const rpBar = document.getElementById('nxaRp');
        if (rpBar) rpBar.hidden = true;

        const nxa = document.getElementById('nxa');
        if (nxa) nxa.classList.add('nx-roles');

        ['nxaVCh', 'nxaVPw', 'nxaVPh', 'nxaVIn', 'nxaVUp', 'nxaVFp', 'nxaVGg'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.hidden = true;
        });
        const nForm = document.getElementById('nxaVNew');
        if (nForm) nForm.hidden = false;

        const h = document.querySelector('#authModal h3');
        if (h) h.textContent = 'Create Student Account';
        const sub = document.getElementById('nxaSub');
        if (sub) sub.textContent = 'Please enter your student details and official USN to continue.';

        // Blank out details (except email if provided) so user starts clean
        ['nxlName', 'nxlUsn', 'nxlDob', 'nxlNp', 'nxlNp2', 'nxlNick', 'nxlBio'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.value = '';
        });

        if (typeof window.nwShow === 'function') window.nwShow(1, true);

        const nameField = document.getElementById('nxlName');
        if (nameField) nameField.focus();

        setTimeout(() => { window.__openingCreateAccount = false; }, 200);
      }, 50);
    };

    // Google Cloud OAuth 2.0 & Identity Services Integration
    let googleClientId = "678657142900-oibcoi8ind88u1l11e6mgk5cic8qqasm.apps.googleusercontent.com";
    let tokenClient = null;

    // Google rejects the request before the account chooser when the page origin
    // is not an Authorized JavaScript origin on the OAuth client, so name the
    // origin that has to be registered instead of failing silently.
    function googleBlockedMessage(type) {
      if (type === 'popup_failed_to_open') return 'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.';
      return 'Google sign-in was blocked for ' + window.location.origin + '. Add that exact origin to Authorized JavaScript origins on the Google OAuth client.';
    }

    async function initGoogleAuth() {
      try {
        const res = await fetch(`${API_BASE}/auth/google/config`);
        if (res.ok) {
          const cfg = await res.json();
          if (cfg && cfg.clientId) googleClientId = cfg.clientId;
        }
      } catch (e) {
        console.warn('Google config notice:', e.message);
      }

      function renderGsiButton() {
        const overlay = document.getElementById('g_id_signin_overlay');
        if (overlay && window.google && window.google.accounts && window.google.accounts.id && window.google.accounts.id.renderButton) {
          try {
            overlay.innerHTML = '';
            window.google.accounts.id.renderButton(overlay, {
              type: 'standard',
              theme: 'outline',
              size: 'large',
              text: 'continue_with',
              shape: 'pill',
              width: 320,
              logo_alignment: 'left'
            });
          } catch (rErr) {
            console.warn('GSI renderButton error:', rErr.message);
          }
        }
      }
      window.renderGoogleButtonOverlay = renderGsiButton;

      function setupGSI() {
        if (!window.google || !window.google.accounts) return false;
        try {
          if (window.google.accounts.id) {
            window.google.accounts.id.initialize({
              client_id: googleClientId,
              callback: handleGoogleCredentialResponse,
              auto_select: false,
              cancel_on_tap_outside: true,
              use_fedcm_for_prompt: true
            });
            gsiReady = true;
            renderGsiButton();
          }

          if (window.google.accounts.oauth2) {
            tokenClient = window.google.accounts.oauth2.initTokenClient({
              client_id: googleClientId,
              scope: 'email profile openid',
              callback: async (tokenResponse) => {
                if (tokenResponse && tokenResponse.access_token) {
                  clearGoogleError();
                  await sendGoogleTokenToBackend({ accessToken: tokenResponse.access_token });
                } else if (tokenResponse && tokenResponse.error) {
                  console.warn('OAuth token error:', tokenResponse.error);
                  googleError('Google sign-in was canceled or failed: ' + tokenResponse.error);
                }
              },
              error_callback: (err) => {
                console.warn('Google token error:', err);
                googleError('Google sign-in error: ' + (err.message || err.type || 'Popup blocked or canceled'));
              }
            });
          }

          if (window.google.accounts.oauth2) {
            tokenClient = window.google.accounts.oauth2.initTokenClient({
              client_id: googleClientId,
              scope: 'email profile openid',
              callback: async (tokenResponse) => {
                if (tokenResponse && tokenResponse.access_token) {
                  await sendGoogleTokenToBackend({ accessToken: tokenResponse.access_token });
                }
              },
              error_callback: (err) => {
                const type = (err && err.type) || '';
                if (type === 'popup_closed') return;
                if (typeof showToast === 'function') showToast(googleBlockedMessage(type), 'error');
                console.warn('Google sign-in error:', type, 'page origin:', window.location.origin);
              },
            });
          }
          return true;
        } catch (err) {
          console.warn('GSI setup notice:', err.message);
          return false;
        }
      }

      if (!setupGSI()) {
        let tries = 0;
        const t = setInterval(() => {
          tries++;
          if (setupGSI() || tries > 20) clearInterval(t);
        }, 500);
      }
    }
    window.initGoogleAuth = initGoogleAuth;

    async function handleGoogleCredentialResponse(response) {
      if (!response || !response.credential) {
        console.warn('Google GSI callback received without credential');
        return;
      }
      await sendGoogleTokenToBackend({ credential: response.credential });
    }

    // In-memory state for Google-authenticated onboarding
    window.__googleOnboardingData = null;

    const QUIZ_QUESTIONS = [
      {
        q: "What pulls you into a book?",
        opts: [
          ["a", "A story to get lost in (Fiction & Literature)"],
          ["b", "Something real that happened (Non-fiction & History)"],
          ["c", "How things work (Science & Engineering)"],
          ["d", "Ideas that change how I think (Philosophy)"],
          ["e", "Ways to improve my life (Self-help)"],
          ["f", "Clear explanations for my course (Academic/Textbook)"]
        ]
      },
      {
        q: "It's midnight and the library is yours. Where do you wander?",
        opts: [
          ["a", "Fantasy, novels and classics"],
          ["b", "Old maps and dusty archives"],
          ["c", "Circuit boards and lab manuals"],
          ["d", "A quiet corner with big questions"],
          ["e", "A study desk piled with notes"],
          ["f", "The self-growth shelf"]
        ]
      },
      {
        q: "Which subjects do you enjoy most?",
        opts: [
          ["a", "Numbers and logic (Mathematics & CS)"],
          ["b", "Machines and building things (Engineering)"],
          ["c", "The past and its people (History)"],
          ["d", "Life and the universe (Science)"],
          ["e", "Language and storytelling (Literature)"],
          ["f", "The mind and habits (Self-help)"]
        ]
      },
      {
        q: "Who would you invite to dinner?",
        opts: [
          ["a", "A scientist who just made a discovery"],
          ["b", "A historian with wild stories"],
          ["c", "A philosopher who loves to argue"],
          ["d", "A founder who built something big"],
          ["e", "An inventor with a toolbox"],
          ["f", "A novelist with a plot twist"]
        ]
      },
      {
        q: "A free rainy afternoon. What are you doing?",
        opts: [
          ["a", "Curled up with a gripping novel"],
          ["b", "Watching a documentary, then researching it"],
          ["c", "Solving puzzles or writing code"],
          ["d", "Journaling and planning goals"],
          ["e", "Taking something apart to see how it works"],
          ["f", "Reading someone's inspiring life story"]
        ]
      },
      {
        q: "What do you usually read for?",
        opts: [
          ["a", "Exams and coursework"],
          ["b", "Skills for my career"],
          ["c", "Personal growth & reflection"],
          ["d", "Escape and relaxation"],
          ["e", "Pure curiosity about the world"]
        ]
      }
    ];

    window.__googleQuizAnswers = {
      0: ["c"],
      1: ["c"],
      2: ["a"],
      3: ["e"],
      4: ["c"],
      5: ["b"]
    };

    function renderReadingQuizOnPage3() {
      const genBox = document.getElementById('nxlGen');
      if (!genBox) return;

      const genL = document.getElementById('nxlGenL');
      if (genL) genL.textContent = 'Reading-Interest Quiz';

      let html = `<div id="bnxQuizContainer" style="display:flex;flex-direction:column;gap:12px;margin-top:6px;max-height:320px;overflow-y:auto;padding-right:4px;">`;

      QUIZ_QUESTIONS.forEach((Q, qi) => {
        const sel = window.__googleQuizAnswers[qi] || [];
        html += `<div style="background:rgba(243,233,216,0.4);border:1px solid rgba(166,123,125,0.25);border-radius:12px;padding:10px 12px;">
          <p style="font-weight:700;font-size:12px;margin:0 0 6px;color:var(--nx-ivory,#46282A);">Q${qi + 1}. ${escapeHtml(Q.q)}</p>
          <div style="display:grid;grid-template-columns:1fr;gap:4px;">
            ${Q.opts.map(([optId, optLabel]) => {
          const isSelected = sel.includes(optId);
          return `<button type="button" class="bnx-quiz-pill" data-qi="${qi}" data-opt="${escapeHtml(optId)}" style="text-align:left;padding:6px 10px;border-radius:8px;font-size:11.5px;font-weight:${isSelected ? '700' : '500'};border:1px solid ${isSelected ? '#C9AE7E' : 'rgba(166,123,125,0.25)'};background:${isSelected ? '#46282A' : 'rgba(255,255,255,0.7)'};color:${isSelected ? '#FDFBF7' : '#3F2528'};cursor:pointer;transition:all 0.15s ease;">
                <span style="display:inline-block;width:14px;height:14px;line-height:14px;text-align:center;border-radius:50%;font-size:9px;margin-right:6px;background:${isSelected ? '#C9AE7E' : 'rgba(166,123,125,0.2)'};color:${isSelected ? '#1B140D' : 'inherit'};font-weight:700;">${escapeHtml(optId.toUpperCase())}</span>${escapeHtml(optLabel)}
              </button>`;
        }).join('')}
          </div>
        </div>`;
      });

      html += `</div>`;
      genBox.innerHTML = html;

      genBox.querySelectorAll('.bnx-quiz-pill').forEach(btn => {
        btn.onclick = function (e) {
          e.preventDefault();
          const qi = parseInt(this.getAttribute('data-qi'), 10);
          const opt = this.getAttribute('data-opt');
          const current = window.__googleQuizAnswers[qi] || [];
          const idx = current.indexOf(opt);
          if (idx >= 0) {
            if (current.length > 1) current.splice(idx, 1);
          } else {
            current.push(opt);
          }
          window.__googleQuizAnswers[qi] = current;
          saveOnboardingDraft({ quizAnswers: window.__googleQuizAnswers });
          renderReadingQuizOnPage3();
        };
      });
    }

    // PAGE 1 -> PAGE 2 TRANSITION: Open Student Registration Page
    function openGoogleStudentOnboarding(googleUser) {
      window.__googleOnboardingData = {
        email: googleUser.email,
        name: googleUser.name,
        googleId: googleUser.googleId,
        token: googleUser.token
      };

      const authModal = document.getElementById('authModal');
      if (authModal) {
        authModal.classList.remove('hidden');
        authModal.style.display = 'flex';
      }

      // Explicitly unhide nxaUser and hide nxaStaff and nxaRp
      const nxaUser = document.getElementById('nxaUser');
      if (nxaUser) nxaUser.hidden = false;
      const nxaStaff = document.getElementById('nxaStaff');
      if (nxaStaff) nxaStaff.hidden = true;
      const nxa = document.getElementById('nxa');
      if (nxa) nxa.classList.remove('nx-roles');
      const nxaRp = document.getElementById('nxaRp');
      if (nxaRp) nxaRp.hidden = true;
      const nxaBanner = document.getElementById('nxaBanner');
      if (nxaBanner) { nxaBanner.hidden = true; nxaBanner.textContent = ''; }

      // Hide all other modal forms
      ['nxaVCh', 'nxaVPw', 'nxaVPh', 'nxaVIn', 'nxaVUp', 'nxaVFp'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.hidden = true;
      });

      // Show nxaVNew form
      const nxaVNew = document.getElementById('nxaVNew');
      if (nxaVNew) {
        nxaVNew.hidden = false;
        nxaVNew.style.display = 'block';
      }

      const emChip = document.getElementById('nxlNwEm');
      if (emChip) emChip.textContent = googleUser.email + '  ·  verified by Google';

      // PAGE 2: Field 1 - Full name prefilled from Google (editable)
      const nameInput = document.getElementById('nxlName');
      if (nameInput) {
        nameInput.value = googleUser.name || '';
        nameInput.removeAttribute('readonly');
      }

      // PAGE 2: Field 2 - USN
      const usnInput = document.getElementById('nxlUsn');
      if (usnInput) {
        usnInput.value = googleUser.usn || '';
      }

      // PAGE 2: Field 3 - Date of Birth
      const dobInput = document.getElementById('nxlDob');
      if (dobInput) {
        dobInput.value = googleUser.dob || '';
      }

      // PAGE 2: Field 4 - Password creation
      const pwInput = document.getElementById('nxlNp');
      if (pwInput) {
        const f = pwInput.closest('.nxa-f');
        if (f) f.style.display = '';
        pwInput.value = '';
        pwInput.placeholder = 'Create your BookNexus password (min 6 characters)';
      }
      const pw2Input = document.getElementById('nxlNp2');
      if (pw2Input) {
        const f = pw2Input.closest('.nxa-f');
        if (f) f.style.display = '';
        pw2Input.value = '';
        pw2Input.placeholder = 'Confirm your password';
      }

      // Modal titles & button
      const titleEl = authModal && authModal.querySelector('h3');
      if (titleEl) titleEl.textContent = 'Student Registration';
      const subEl = document.getElementById('nxaSub');
      if (subEl) subEl.textContent = 'Enter your student details and create a password for BookNexus.';

      const btn = document.getElementById('nxlNwBtn');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Continue';
      }

      // Ensure Step 1 (PAGE 2) is visible and Step 2 (PAGE 3) is hidden
      const s1 = document.getElementById('nxlS1');
      const s2 = document.getElementById('nxlS2');
      if (s1) s1.hidden = false;
      if (s2) s2.hidden = true;
      const bk = document.getElementById('nxlBk');
      if (bk) bk.hidden = true;
      const p2 = document.getElementById('nxlP2');
      if (p2) p2.className = '';
      const stepLbl = document.getElementById('nxlStepLbl');
      if (stepLbl) stepLbl.textContent = 'Step 1 of 2 · Student Details';

      if (typeof showToast === 'function') {
        showToast('Google account selected! Please complete your details and set a password.', 'info');
      }
    }
    window.openGoogleStudentOnboarding = openGoogleStudentOnboarding;

      // Step switching helper
    window.nxlStep = function (n) {
      const s1 = document.getElementById('nxlS1');
      const s2 = document.getElementById('nxlS2');
      const bk = document.getElementById('nxlBk');
      const p2 = document.getElementById('nxlP2');
      const stepLbl = document.getElementById('nxlStepLbl');
      const authModal = document.getElementById('authModal');
      const h3 = authModal && authModal.querySelector('h3');
      const sub = document.getElementById('nxaSub');
      const btn = document.getElementById('nxlNwBtn');

      if (getOnboardingToken()) {
        saveOnboardingDraft({ step: n });
      }
      if (n === 1) {
        if (s1) s1.hidden = false;
        if (s2) s2.hidden = true;
        if (bk) bk.hidden = true;
        if (p2) p2.className = '';
        if (stepLbl) stepLbl.textContent = 'Step 1 of 2 · Student Details';
        if (h3) h3.textContent = 'Student Registration';
        if (sub) sub.textContent = 'Enter your student details and create a password for BookNexus.';
        if (btn) btn.textContent = 'Continue';
      } else if (n === 2) {
        if (s1) s1.hidden = true;
        if (s2) s2.hidden = false;
        if (bk) bk.hidden = false;
        if (p2) p2.className = 'on';
        if (stepLbl) stepLbl.textContent = 'Step 2 of 2 · About you & Quiz';
        if (h3) h3.textContent = 'About You & Reading Quiz';
        if (sub) sub.textContent = 'Tell us what to call you, a short bio, and answer the reading-interest quiz.';
        if (btn) btn.textContent = 'Submit / Continue';
        renderReadingQuizOnPage3();
      }
    };

    const origNxlBack = window.nxlBack;
    window.nxlBack = function () {
      clearOnboardingState();
      const nxa = document.getElementById('nxa');
      if (nxa) nxa.classList.remove('nx-roles');
      if (typeof origNxlBack === 'function') {
        try { origNxlBack.apply(this, arguments); } catch (e) {}
      }
      const chForm = document.getElementById('nxaVCh');
      if (chForm) { chForm.hidden = false; chForm.style.display = 'block'; }
      const nwForm = document.getElementById('nxaVNew');
      if (nwForm) { nwForm.hidden = true; nwForm.style.display = 'none'; }
      const pwForm = document.getElementById('nxaVPw');
      if (pwForm) { pwForm.hidden = true; pwForm.style.display = 'none'; }
      const phForm = document.getElementById('nxaVPh');
      if (phForm) { phForm.hidden = true; phForm.style.display = 'none'; }
      const fpForm = document.getElementById('nxaVFp');
      if (fpForm) { fpForm.hidden = true; fpForm.style.display = 'none'; }
      const usnBadge = document.getElementById('nxlPwUsn');
      if (usnBadge) usnBadge.style.display = 'none';
      const h3 = document.querySelector('#authModal h3');
      if (h3) h3.textContent = 'Log in or sign up';
      const sub = document.getElementById('nxaSub');
      if (sub) sub.textContent = 'Continue with your email. Your college details are filled in automatically.';
      const emInput = document.getElementById('nxlEm');
      if (emInput && window.__currentAuthEmail) emInput.value = window.__currentAuthEmail;
    };

    function handleGoogleAuthSuccess(data) {
      const u = data.data || data.user || {};
      const token = data.token || u.token || (data.data && data.data.token);

      // If new student or incomplete profile -> launch PAGE 2 (Student Details)
      if (data.needsOnboarding || u.registrationCompleted === false || u.quizCompleted === false) {
        if (token) {
          setOnboardingToken(token);
          saveOnboardingDraft({
            flow: 'google',
            step: 1,
            email: u.email,
            name: u.name,
            usn: u.usn || '',
            dob: u.dob || '',
            googleId: u.googleId || ''
          });
        }
        openGoogleStudentOnboarding(u);
        return;
      }

      // Returning Google student with complete profile -> DIRECT ONE-CLICK LOGIN TO HOME!
      authToken = token;
      localStorage.setItem('booknexus_token', token);
      localStorage.setItem('currentUser', JSON.stringify(u));

      const studentUsn = u.usn || ('USN-' + (u.email || '').split('@')[0].toUpperCase().slice(0, 8));
      if (!window.NX_COLLEGE) window.NX_COLLEGE = {};
      window.NX_COLLEGE[studentUsn] = {
        usn: studentUsn,
        name: u.name,
        email: u.email,
        dept: u.branch || 'Computer Science',
        branch: u.branch || 'Computer Science',
        semester: u.semester || '1',
        college: u.college || 'Engineering Campus',
        phone: u.mobile || u.phone || '',
        dob: u.dob || '',
        secretId: u.preferredName || u.name.split(' ')[0]
      };

      currentUser = {
        name: u.name,
        rollNo: studentUsn,
        email: u.email,
        dept: u.branch || 'Computer Science',
        year: u.semester || '',
        phone: u.mobile || u.phone || '',
        anonId: u.preferredName || u.name.split(' ')[0]
      };
      window.currentUser = currentUser;

      if (typeof window.nxLinkUSN === 'function') {
        window.nxLinkUSN(window.NX_COLLEGE[studentUsn]);
      }

      if (typeof window.nxSessionSet === 'function') {
        window.bnSessionUser = u;
        window.nxSessionSet('student', studentUsn, u.name, u.email);
      }
      document.body.classList.remove('nx-guest');

      if (typeof setUserRole === 'function') setUserRole('student');
      if (typeof switchNav === 'function') switchNav('home');
      if (typeof renderNavLinks === 'function') renderNavLinks();
      if (typeof closeModal === 'function') closeModal('authModal');
      const authModal = document.getElementById('authModal');
      if (authModal) authModal.classList.add('hidden');

      if (typeof gxRender === 'function') gxRender();
      if (typeof renderHomeShelf === 'function') renderHomeShelf();
      if (typeof renderHomeStats === 'function') renderHomeStats();

      // Librarian / admin who signed in with Google on their staff account.
      if (u.role === 'admin' || u.role === 'librarian') {
        enterSignedInStaff(u);
        return;
      }

      // Authenticated student: straight to the original BookNexus home page directly!
      enterSignedInStudent(u, `Welcome back, ${u.preferredName || u.name}!`);
    }

    function renderNumberMatchingModal(challengeData) {
      const { challengeId, secret, displayedNumber, options } = challengeData;
      const authModalEl = document.getElementById('authModal');
      if (authModalEl) {
        authModalEl.dataset.wasOpenBeforeNumMatch = authModalEl.classList.contains('hidden') ? '0' : '1';
        authModalEl.classList.add('hidden');
        authModalEl.style.display = 'none';
      }
      let modal = document.getElementById('numberMatchModal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'numberMatchModal';
        modal.className = 'fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4';
        modal.style.zIndex = '200';
        modal.innerHTML = `
          <div class="bg-brand-ivory dark:bg-zinc-900 rounded-3xl max-w-md w-full p-6 sm:p-8 relative border border-brand-rosewood/20 dark:border-zinc-800 shadow-2xl text-center">
            <h3 class="text-xl font-bold mb-2">Google Sign-in Verification</h3>
            <p class="text-sm text-zinc-600 dark:text-zinc-400 mb-4">Select the number matching your sign-in prompt:</p>
            <div class="text-4xl font-extrabold text-brand-burgundy dark:text-brand-rosewood mb-6 tracking-wider" id="nxaVNumberMatch">${escapeHtml(displayedNumber)}</div>
            <div id="nxaNumberMatchOptions" class="grid grid-cols-3 gap-3 mb-4"></div>
            <p id="nxaNumberMatchErr" class="text-xs text-red-500 hidden mb-3"></p>
            <button type="button" id="nxaNumberMatchCancel" class="text-xs text-zinc-500 hover:underline">Cancel</button>
          </div>
        `;
        document.body.appendChild(modal);
      } else {
        const numEl = document.getElementById('nxaVNumberMatch');
        if (numEl) numEl.textContent = displayedNumber;
        modal.classList.remove('hidden');
        modal.style.zIndex = '200';
        modal.style.display = 'flex';
      }

      const optContainer = document.getElementById('nxaNumberMatchOptions');
      const errEl = document.getElementById('nxaNumberMatchErr');
      if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }

      if (optContainer) {
        optContainer.innerHTML = '';
        (options || [displayedNumber]).forEach(num => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'py-3 px-4 bg-brand-cream hover:bg-brand-parchment dark:bg-zinc-800 dark:hover:bg-zinc-700 text-lg font-bold rounded-xl transition border border-brand-rosewood/10';
          btn.textContent = num;
          btn.onclick = async () => {
            btn.disabled = true;
            try {
              const confirmPayload = { challengeId, secret, selectedNumber: Number(num) };
              const res = await fetch(`${API_BASE}/auth/student/google/confirm-number`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(confirmPayload)
              });
              const cData = await res.json().catch(() => ({}));
              if (!res.ok || !cData.success) {
                if (errEl) {
                  errEl.textContent = cData.message || 'Incorrect number selected.';
                  errEl.classList.remove('hidden');
                }
                btn.disabled = false;
                return;
              }
              modal.classList.add('hidden');
              modal.style.display = 'none';
              handleGoogleAuthSuccess(cData);
            } catch (e) {
              if (errEl) {
                errEl.textContent = 'Verification error: ' + e.message;
                errEl.classList.remove('hidden');
              }
              btn.disabled = false;
            }
          };
          optContainer.appendChild(btn);
        });
      }

      const cancelBtn = document.getElementById('nxaNumberMatchCancel');
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          modal.classList.add('hidden');
          modal.style.display = 'none';
          const authEl = document.getElementById('authModal');
          if (authEl && authEl.dataset.wasOpenBeforeNumMatch === '1') {
            authEl.classList.remove('hidden');
            authEl.style.display = 'flex';
          }
        };
      }
    }

    async function sendGoogleTokenToBackend(payload) {
      try {
        if (typeof showToast === 'function') showToast('Authenticating with Google...', 'info');
        const res = await fetch(`${API_BASE}/auth/student/google`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data.success) {
          const msg = (data && data.message) || `Google sign-in failed (HTTP ${res.status}).`;
          if (typeof window.nxaView === 'function') window.nxaView('ch', true);
          const el = document.getElementById('nxlGoogleE');
          if (el) { el.textContent = msg; el.hidden = false; }
          const banner = document.getElementById('nxaBanner');
          if (banner) { banner.className = 'nxa-banner bad'; banner.textContent = msg; banner.hidden = false; }
          if (typeof showToast === 'function') showToast(msg, 'error');
          if (window.google && window.google.accounts && window.google.accounts.id) {
            try { window.google.accounts.id.disableAutoSelect(); } catch (e) { }
          }
          return;
        }

        // Handle Google Number Matching challenge
        if (data.challengeId && data.displayedNumber) {
          renderNumberMatchingModal(data);
          return;
        }

        if (data && data.success) {
          handleGoogleAuthSuccess(data);
        }
      } catch (err) {
        console.warn('Google backend auth error:', err.message);
        if (typeof showToast === 'function') showToast('Google sign-in error: ' + err.message, 'error');
      }
    }

    // SESSION ENTRY HELPERS
    function enterSignedInStudent(u, msg) {
      if (!u) return;
      if (u.token) {
        authToken = u.token;
        localStorage.setItem('booknexus_token', u.token);
      }
      localStorage.setItem('currentUser', JSON.stringify(u));
      localStorage.setItem('booknexus_user', JSON.stringify(u));

      const studentUsn = u.usn || ('USN-' + (u.email || '').split('@')[0].toUpperCase().slice(0, 8));
      if (!window.NX_COLLEGE) window.NX_COLLEGE = {};
      window.NX_COLLEGE[studentUsn] = {
        usn: studentUsn,
        name: u.name,
        email: u.email,
        dept: u.branch || 'Computer Science',
        branch: u.branch || 'Computer Science',
        semester: u.semester || '1',
        college: u.college || 'Engineering Campus',
        phone: u.mobile || u.phone || '',
        dob: u.dob || '',
        secretId: u.preferredName || (u.name ? u.name.split(' ')[0] : 'Student')
      };

      currentUser = {
        name: u.name,
        rollNo: studentUsn,
        email: u.email,
        dept: u.branch || 'Computer Science',
        year: u.semester || '',
        phone: u.mobile || u.phone || '',
        anonId: u.preferredName || (u.name ? u.name.split(' ')[0] : 'Student')
      };
      window.currentUser = currentUser;

      if (typeof window.nxLinkUSN === 'function') {
        try { window.nxLinkUSN(window.NX_COLLEGE[studentUsn]); } catch (e) { }
      }

      if (typeof window.nxSessionSet === 'function') {
        window.bnSessionUser = u;
        window.nxSessionSet('student', studentUsn, u.name, u.email);
      }
      document.body.classList.remove('nx-guest');

      if (typeof setUserRole === 'function') {
        try { setUserRole('student'); } catch (e) { }
      }
      if (typeof switchNav === 'function') {
        try { switchNav('home'); } catch (e) { }
      }
      if (typeof renderNavLinks === 'function') {
        try { renderNavLinks(); } catch (e) { }
      }
      if (typeof closeModal === 'function') {
        try { closeModal('authModal'); } catch (e) { }
      }
      const authModal = document.getElementById('authModal');
      if (authModal) {
        authModal.classList.add('hidden');
        authModal.style.display = 'none';
      }

      // Update profile & auth buttons
      const aLbl = document.getElementById('userAuthLabel');
      if (aLbl) aLbl.textContent = 'Sign out';
      const aBtn = document.getElementById('userAuthBtn');
      if (aBtn) aBtn.setAttribute('onclick', 'nxSignOut()');
      const pBtn = document.getElementById('profileBtn');
      if (pBtn) {
        const span = pBtn.querySelector('span:not(.material-symbols-outlined)');
        if (span) span.textContent = u.preferredName || (u.name ? u.name.split(' ')[0] : 'Student');
      }

      // Refresh original animated homepage displays
      if (typeof gxRender === 'function') { try { gxRender(); } catch (e) { } }
      if (typeof renderHomeShelf === 'function') { try { renderHomeShelf(); } catch (e) { } }
      if (typeof renderHomeStats === 'function') { try { renderHomeStats(); } catch (e) { } }
      if (typeof renderBookGrid === 'function') { try { renderBookGrid(); } catch (e) { } }

      if (typeof showToast === 'function') {
        showToast(msg || `Welcome back, ${u.preferredName || u.name}!`, 'success');
      }
      if (typeof window.updateNavProfile === 'function') {
        try { window.updateNavProfile(); } catch (e) { }
      }
    }

    function enterSignedInStaff(u) {
      if (!u) return;
      if (u.token) {
        authToken = u.token;
        localStorage.setItem('booknexus_token', u.token);
      }
      localStorage.setItem('currentUser', JSON.stringify(u));
      localStorage.setItem('booknexus_user', JSON.stringify(u));
      const role = (u.role === 'admin') ? 'admin' : 'librarian';
      const staffId = u.staffId || u.id || u._id || ('STF-' + (u.email || '').split('@')[0].toUpperCase());

      document.body.classList.remove('nx-guest');
      if (typeof enterStaff === 'function') {
        try { enterStaff(role, staffId); } catch (e) { }
      } else {
        if (window.nxSessionSet) window.nxSessionSet(role, staffId, u.name, u.email);
        if (typeof setUserRole === 'function') { try { setUserRole(role); } catch (e) { } }
        window.nxCurStaff = staffId;
        if (typeof closeModal === 'function') { try { closeModal('authModal'); } catch (e) { } }
        const authModal = document.getElementById('authModal');
        if (authModal) {
          authModal.classList.add('hidden');
          authModal.style.display = 'none';
        }
      }
      if (typeof switchNav === 'function') {
        try { switchNav('home'); } catch (e) { }
      }
      if (typeof showToast === 'function') {
        showToast(`Welcome, ${u.name}! Signed in as ${role === 'admin' ? 'Admin' : 'Librarian'}.`, 'success');
      }
    }

    // SESSION ENTRY HELPERS
    function enterSignedInStudent(u, msg) {
      if (!u) return;
      if (u.token) {
        authToken = u.token;
        localStorage.setItem('booknexus_token', u.token);
      }
      localStorage.setItem('currentUser', JSON.stringify(u));
      localStorage.setItem('booknexus_user', JSON.stringify(u));

      const studentUsn = u.usn || ('USN-' + (u.email || '').split('@')[0].toUpperCase().slice(0, 8));
      if (!window.NX_COLLEGE) window.NX_COLLEGE = {};
      window.NX_COLLEGE[studentUsn] = {
        usn: studentUsn,
        name: u.name,
        email: u.email,
        dept: u.branch || 'Computer Science',
        branch: u.branch || 'Computer Science',
        semester: u.semester || '1',
        college: u.college || 'Engineering Campus',
        phone: u.mobile || u.phone || '',
        dob: u.dob || '',
        secretId: u.preferredName || (u.name ? u.name.split(' ')[0] : 'Student')
      };

      currentUser = {
        name: u.name,
        rollNo: studentUsn,
        email: u.email,
        dept: u.branch || 'Computer Science',
        year: u.semester || '',
        phone: u.mobile || u.phone || '',
        anonId: u.preferredName || (u.name ? u.name.split(' ')[0] : 'Student')
      };
      window.currentUser = currentUser;

      if (typeof window.nxLinkUSN === 'function') {
        try { window.nxLinkUSN(window.NX_COLLEGE[studentUsn]); } catch (e) { }
      }

      if (typeof window.nxSessionSet === 'function') {
        window.bnSessionUser = u;
        window.nxSessionSet('student', studentUsn, u.name, u.email);
      }
      document.body.classList.remove('nx-guest');

      if (typeof setUserRole === 'function') {
        try { setUserRole('student'); } catch (e) { }
      }
      if (typeof switchNav === 'function') {
        try { switchNav('home'); } catch (e) { }
      }
      if (typeof renderNavLinks === 'function') {
        try { renderNavLinks(); } catch (e) { }
      }
      if (typeof closeModal === 'function') {
        try { closeModal('authModal'); } catch (e) { }
      } else {
        const authModal = document.getElementById('authModal');
        if (authModal) {
          authModal.classList.add('hidden');
          authModal.style.display = 'none';
        }
      }

      // Update profile & auth buttons
      const aLbl = document.getElementById('userAuthLabel');
      if (aLbl) aLbl.textContent = 'Sign out';
      const aBtn = document.getElementById('userAuthBtn');
      if (aBtn) aBtn.setAttribute('onclick', 'nxSignOut()');
      const pBtn = document.getElementById('profileBtn');
      const nick = (u.preferredName || (u.name ? u.name.split(' ')[0] : 'Student')).trim();
      if (pBtn) {
        const span = pBtn.querySelector('span:not(.material-symbols-outlined)');
        if (span) span.textContent = nick;
      }

      // Trigger original shooting star animation & personalized welcome banner
      setTimeout(() => {
        try {
          if (typeof window.nxStarFlight === 'function') {
            window.nxStarFlight('in');
          }
          if (typeof window.nxHello === 'function') {
            window.nxHello(nick);
          }
        } catch (e) {
          console.warn('Welcome animation notice:', e);
        }
      }, 350);

      // Refresh original animated homepage displays
      if (typeof gxRender === 'function') { try { gxRender(); } catch (e) { } }
      if (typeof renderHomeShelf === 'function') { try { renderHomeShelf(); } catch (e) { } }
      if (typeof renderHomeStats === 'function') { try { renderHomeStats(); } catch (e) { } }
      if (typeof renderBookGrid === 'function') { try { renderBookGrid(); } catch (e) { } }

      if (typeof showToast === 'function') {
        showToast(msg || `Welcome back, ${u.preferredName || u.name}!`, 'success');
      }
      if (typeof window.updateNavProfile === 'function') {
        try { window.updateNavProfile(); } catch (e) { }
      }
    }

    function enterSignedInStaff(u) {
      if (!u) return;
      if (u.token) {
        authToken = u.token;
        localStorage.setItem('booknexus_token', u.token);
      }
      localStorage.setItem('currentUser', JSON.stringify(u));
      localStorage.setItem('booknexus_user', JSON.stringify(u));
      const role = (u.role === 'admin') ? 'admin' : 'librarian';
      const staffId = u.staffId || u.id || u._id || ('STF-' + (u.email || '').split('@')[0].toUpperCase());

      document.body.classList.remove('nx-guest');
      if (typeof enterStaff === 'function') {
        try { enterStaff(role, staffId); } catch (e) { }
      } else {
        if (typeof setUserRole === 'function') { try { setUserRole(role); } catch (e) { } }
        window.nxCurStaff = staffId;
        if (typeof closeModal === 'function') { try { closeModal('authModal'); } catch (e) { } }
        else {
          const authModal = document.getElementById('authModal');
          if (authModal) {
            authModal.classList.add('hidden');
            authModal.style.display = 'none';
          }
        }
      }
      window.currentRole = role;
      if (window.nxSessionSet) window.nxSessionSet(role, staffId, u.name, u.email);

      const nick = (u.name ? u.name.split(' ')[0] : (role === 'admin' ? 'Admin' : 'Librarian')).trim();
      setTimeout(() => {
        try {
          if (typeof window.nxStarFlight === 'function') {
            window.nxStarFlight('in');
          }
          if (typeof window.nxHello === 'function') {
            window.nxHello(nick);
          }
        } catch (e) { }
      }, 350);

      if (typeof switchNav === 'function') {
        try { switchNav('home'); } catch (e) { }
      }
      if (typeof showToast === 'function') {
        showToast(`Welcome, ${u.name}! Signed in as ${role === 'admin' ? 'Admin' : 'Librarian'}.`, 'success');
      }
    }

    // SIGN-OUT BEHAVIOUR WITH SHOOTING STAR FAREWELL
    function executeSecureSignOut() {
      const who = (function () {
        try {
          const cu = window.currentUser || {};
          const p = (typeof nxProfile !== 'undefined' && nxProfile) || {};
          return String(p.nickname || cu.anonId || cu.preferredName || (cu.name ? cu.name.split(' ')[0] : '')).trim();
        } catch (e) { return ''; }
      })();

      // 1. Play the shooting-star animation travelling across the top section
      try {
        if (typeof window.nxStarFlight === 'function') {
          window.nxStarFlight('out');
        }
      } catch (e) { console.warn('Sign-out star notice:', e); }

      // 2. Play the farewell message: "Thank you, <name>" -> dissolves -> "Please visit again"
      try {
        if (typeof window.nxFarewell === 'function') {
          const bus = window.__nxSo;
          if (bus && !bus.dead && !bus.used) {
            bus.used = true;
            try { window.nxFarewell(who, bus); } catch (x) { bus.dead = true; }
          } else {
            setTimeout(() => { try { window.nxFarewell(who); } catch (x) { } }, 150);
          }
        }
      } catch (e) { console.warn('Sign-out farewell notice:', e); }

      // 3. Notify backend to revoke tokenVersion before clearing local session
      const tokenToRevoke = authToken || localStorage.getItem('booknexus_token');
      if (tokenToRevoke) {
        try {
          fetch(`${API_BASE}/auth/logout`, {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + tokenToRevoke },
            keepalive: true,
          }).catch(() => {});
        } catch (e) {}
      }

      // 4. Clear session and return to guest homepage
      resetClientToGuestState();
      if (typeof showToast === 'function') {
        showToast('Signed out on all your devices.', 'info');
      }
    }

    window.nxSignOut = function (direct) {
      if (direct === true) {
        executeSecureSignOut();
        return;
      }
      document.getElementById('nxSoDlg')?.remove();
      document.body.insertAdjacentHTML('beforeend', '<div id="nxSoDlg" role="dialog" aria-modal="true" aria-labelledby="nxSoT" class="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"><div class="bg-brand-cream dark:bg-brand-darkCard rounded-3xl border border-brand-rosewood/20 shadow-2xl max-w-sm w-full p-6 space-y-4"><h4 id="nxSoT" class="font-display text-lg font-bold text-brand-rosewood dark:text-white">Sign out of Book NEXUS?</h4><p class="text-xs text-gray-600 dark:text-gray-300 font-medium">Are you sure you want to sign out? You will need to sign in again to continue.</p><div class="flex justify-end gap-2"><button type="button" id="nxSoNo" class="px-4 py-2 rounded-full text-xs font-bold text-brand-rosewood dark:text-white border border-brand-rosewood/20">Cancel</button><button type="button" id="nxSoYes" class="px-5 py-2 rounded-full text-xs font-bold bg-brand-rosewood text-white shadow">Yes, sign out</button></div></div></div>');
      const close = () => { document.getElementById('nxSoDlg')?.remove(); document.removeEventListener('keydown', esc); };
      const esc = e => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', esc);
      const noBtn = document.getElementById('nxSoNo');
      if (noBtn) noBtn.onclick = close;
      const yesBtn = document.getElementById('nxSoYes');
      if (yesBtn) {
        yesBtn.onclick = () => {
          close();
          window.__nxQuiet = true;
          try {
            executeSecureSignOut();
          } finally {
            setTimeout(() => { window.__nxQuiet = false; }, 1500);
          }
        };
      }
      const dlg = document.getElementById('nxSoDlg');
      if (dlg) {
        dlg.addEventListener('click', e => { if (e.target.id === 'nxSoDlg') close(); });
      }
      if (noBtn) noBtn.focus();
    };

    // FORM SUBMISSION & NAVIGATION FOR PAGE 2 & PAGE 3
    const origNxlCreate = window.nxlCreate;
    window.nxlCreate = async function (e) {
      if (e && e.preventDefault) e.preventDefault();

      const isGoogle = !!window.__googleOnboardingData;
      const kit = typeof K === 'function' ? K() : {
        clearErrs: (f) => {
          if (!f) return;
          f.querySelectorAll('.nxa-err').forEach(el => { el.textContent = ''; el.hidden = true; });
          f.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'));
        },
        banner: (msg, type) => {
          const b = document.getElementById('nxaBanner');
          if (b) {
            if (msg) {
              b.className = 'nxa-banner ' + (type || 'bad');
              b.textContent = msg;
              b.hidden = false;
            } else {
              b.textContent = '';
              b.hidden = true;
            }
          }
          if (msg && typeof showToast === 'function') showToast(msg, type === 'bad' ? 'error' : 'info');
        },
        fieldErr: (id, msg) => {
          const err = document.getElementById(id + 'E');
          if (err) { err.textContent = msg; err.hidden = false; }
          const input = document.getElementById(id);
          if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
          return false;
        }
      };

      const form = document.getElementById('nxaVNew');
      if (typeof kit.clearErrs === 'function') kit.clearErrs(form);
      if (typeof kit.banner === 'function') kit.banner('');

      const s1 = document.getElementById('nxlS1');
      const s2 = document.getElementById('nxlS2');
      const isStep1 = s1 && !s1.hidden;

      // ========================================================
      // PAGE 2 – Student Details Validation & Advance to PAGE 3
      // ========================================================
      if (isStep1) {
        const nameEl = document.getElementById('nxlName');
        const usnEl = document.getElementById('nxlUsn');
        const dobEl = document.getElementById('nxlDob');
        const pwEl = document.getElementById('nxlNp');
        const pw2El = document.getElementById('nxlNp2');

        const name = nameEl ? nameEl.value.trim().replace(/\s+/g, ' ') : '';
        // Requirement 2: Normalize USN by trimming spaces and converting to uppercase
        const rawUsn = usnEl ? usnEl.value.replace(/\s+/g, '').toUpperCase() : '';
        if (usnEl) usnEl.value = rawUsn;
        const dob = dobEl ? dobEl.value.trim() : '';
        const pw = pwEl ? pwEl.value.trim() : '';
        const pw2 = pw2El ? pw2El.value.trim() : '';

        let ok = true;
        if (!name || name.length < 2) {
          ok = kit.fieldErr('nxlName', 'Enter your full name.') && false;
        }
        if (!rawUsn) {
          ok = kit.fieldErr('nxlUsn', 'Enter your official USN.') && false;
        } else if (!/^[A-Z0-9_-]{3,16}$/.test(rawUsn)) {
          ok = kit.fieldErr('nxlUsn', 'USN must contain letters, numbers and hyphens (3-16 characters).') && false;
        }

        // Requirement 3: Validate Date of Birth and reject invalid or future dates
        const todayIso = new Date().toISOString().split('T')[0];
        if (!dob) {
          ok = kit.fieldErr('nxlDob', 'Enter your date of birth.') && false;
        } else if (dob > todayIso) {
          ok = kit.fieldErr('nxlDob', 'Date of birth cannot be in the future.') && false;
        }

        // Requirement 4: Allow student to create separate BookNexus password
        if (!pw) {
          ok = kit.fieldErr('nxlNp', 'Create a password for your BookNexus account (at least 6 characters).') && false;
        } else if (pw.length < 6) {
          ok = kit.fieldErr('nxlNp', 'Password must be at least 6 characters long.') && false;
        }
        if (!pw2) {
          ok = kit.fieldErr('nxlNp2', 'Confirm your password.') && false;
        } else if (pw && pw !== pw2) {
          ok = kit.fieldErr('nxlNp2', 'Passwords do not match.') && false;
        }

        if (!ok) return;

        // Requirement: Check USN against college roster and store Step 1 in MongoDB
        const btn = document.getElementById('nxlNwBtn');
        const origText = btn ? btn.textContent : 'Continue';
        if (btn) { btn.disabled = true; btn.textContent = 'Verifying college records…'; }

        try {
          const regEmail = (isGoogle && window.__googleOnboardingData)
            ? window.__googleOnboardingData.email
            : (document.getElementById('nxlNwEm')?.textContent.split('·')[0].trim() || window.__currentAuthEmail || (document.getElementById('nxlEm')?.value || '').trim().toLowerCase());

          if (isGoogle) {
            const googleObTok = (window.__googleOnboardingData && window.__googleOnboardingData.token) || getOnboardingToken();
            const verifyRes = await fetch(`${API_BASE}/auth/onboarding/verify-identity`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(googleObTok ? { 'Authorization': `Bearer ${googleObTok}` } : {})
              },
              body: JSON.stringify({
                name,
                usn: rawUsn,
                dob
              })
            });
            const json = await verifyRes.json().catch(() => ({}));
            if (!verifyRes.ok || !json.success) {
              if (verifyRes.status === 401) {
                clearOnboardingState();
                kit.banner('Your 30-minute sign-up session expired. Please start again.', 'bad');
                return;
              }
              const msg = json.message || 'Verification failed. Please check your details.';
              if (json.field === 'dob') kit.fieldErr('nxlDob', msg);
              else if (json.field === 'usn') kit.fieldErr('nxlUsn', msg);
              else if (json.field === 'name') kit.fieldErr('nxlName', msg);
              else kit.banner(msg, 'bad');
              return;
            }

            setOnboardingToken(googleObTok);
            window.__googleOnboardingData = Object.assign({}, window.__googleOnboardingData || {}, {
              email: regEmail,
              name: (json.data && json.data.name) || name,
              usn: (json.data && json.data.usn) || rawUsn,
              dob,
              password: pw,
              token: googleObTok
            });

            window.nxlStep(2);
            const nickEl = document.getElementById('nxlNick');
            const defaultNick = ((json.data && json.data.name) || name).split(' ')[0] || '';
            if (nickEl && !nickEl.value.trim()) {
              nickEl.value = defaultNick;
            }
            saveOnboardingDraft({
              flow: 'google',
              step: 2,
              email: regEmail,
              name: (json.data && json.data.name) || name,
              usn: (json.data && json.data.usn) || rawUsn,
              dob,
              preferredName: nickEl ? nickEl.value : defaultNick,
              bio: (document.getElementById('nxlBio')?.value || ''),
              quizAnswers: window.__googleQuizAnswers
            });
            const modalBody = form.closest('.overflow-y-auto') || form;
            if (modalBody && modalBody.scrollTo) modalBody.scrollTo({ top: 0, behavior: 'smooth' });
            return;
          }

          // 1. Initiate registration verification code via /student/register/start
          const startRes = await fetch(`${API_BASE}/auth/student/register/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: regEmail, usn: rawUsn })
          });
          const startJson = await startRes.json().catch(() => ({}));
          if (!startRes.ok || !startJson.success) {
            const msg = startJson.message || 'Verification failed. Please check your details.';
            kit.banner(msg, 'bad');
            return;
          }

          // 2. Prompt for verification code
          let code = window.prompt("A 6-digit verification code was sent to " + regEmail + ". Enter the code to verify your college registration:");
          code = (code || '').trim();
          if (!code || !/^\d{6}$/.test(code)) {
            kit.banner('A valid 6-digit verification code is required to complete registration.', 'bad');
            return;
          }

          // 3. Verify code and create incomplete student account via /student/register/verify
          const verifyRes = await fetch(`${API_BASE}/auth/student/register/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: regEmail,
              usn: rawUsn,
              code,
              name,
              dob,
              password: pw
            })
          });
          const json = await verifyRes.json().catch(() => ({}));
          if (!verifyRes.ok || !json.success) {
            const msg = json.message || 'Verification failed. Please check your code or details.';
            kit.banner(msg, 'bad');
            return;
          }

          // Save registration state in sessionStorage (survives reload until completion or 30-min expiry)
          const onboardingToken = json.data?.token || json.onboardingToken;
          setOnboardingToken(onboardingToken);
          window.__emailRegistrationData = {
            email: regEmail,
            name,
            usn: rawUsn,
            dob,
            token: onboardingToken
          };

          // Advance to Step 2 – About You
          window.nxlStep(2);
          const nickEl = document.getElementById('nxlNick');
          const defaultNick = (json.data?.name || name).split(' ')[0] || '';
          if (nickEl && !nickEl.value.trim()) {
            nickEl.value = defaultNick;
          }
          saveOnboardingDraft({
            flow: 'email',
            step: 2,
            email: regEmail,
            name,
            usn: rawUsn,
            dob,
            preferredName: nickEl ? nickEl.value : defaultNick,
            bio: (document.getElementById('nxlBio')?.value || ''),
            quizAnswers: window.__googleQuizAnswers
          });
          const modalBody = form.closest('.overflow-y-auto') || form;
          if (modalBody && modalBody.scrollTo) modalBody.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (err) {
          console.error('Step 1 error:', err);
          kit.banner('Could not reach BookNexus server. Please check your connection and try again.', 'bad');
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = origText; }
        }
        return;
      }

      // ========================================================
      // PAGE 3 – About You & Quiz Validation & Final Submission
      // ========================================================
      const nickEl = document.getElementById('nxlNick');
      const bioEl = document.getElementById('nxlBio');
      const nick = nickEl ? nickEl.value.trim() : '';
      const bio = bioEl ? bioEl.value.trim() : '';

      if (!nick || nick.length < 2) {
        return kit.fieldErr('nxlNick', 'Please tell us what we should call you.');
      }
      if (!bio || bio.length < 3) {
        return kit.fieldErr('nxlBio', 'Please write a brief introduction about yourself.');
      }

      // Verify quiz answers
      const defaultQuizAnswers = [["a"], ["a"], ["a"], ["a"], ["a"], ["a"]];
      const quizAnswers = (window.__googleQuizAnswers && (Array.isArray(window.__googleQuizAnswers) ? window.__googleQuizAnswers.length : Object.keys(window.__googleQuizAnswers).length) >= 6)
        ? window.__googleQuizAnswers
        : (window.__suQuizAnswers || (typeof SU !== 'undefined' && SU.answers && Object.keys(SU.answers).length >= 6 ? SU.answers : defaultQuizAnswers));

      const subBtn = document.getElementById('nxlNwBtn');
      if (subBtn) {
        subBtn.disabled = true;
        subBtn.textContent = 'Saving to Database...';
      }

      const emChip = document.getElementById('nxlNwEm');
      const regEmail = (isGoogle && window.__googleOnboardingData)
        ? window.__googleOnboardingData.email
        : (emChip ? emChip.textContent.split('·')[0].trim() : '') || window.__loginEmail || (document.getElementById('nxlEm')?.value || '').trim().toLowerCase();

      const regData = isGoogle ? window.__googleOnboardingData : (window.__emailRegistrationData || {});
      const targetEndpoint = isGoogle ? `${API_BASE}/auth/complete-onboarding` : `${API_BASE}/auth/register-step2`;
      const payload = isGoogle
        ? {
          email: regEmail,
          googleId: regData.googleId,
          name: regData.name,
          usn: regData.usn,
          dob: regData.dob,
          password: regData.password,
          preferredName: nick,
          bio: bio,
          quizAnswers: quizAnswers
        }
        : {
          email: regEmail,
          name: regData.name,
          usn: regData.usn,
          dob: regData.dob,
          password: regData.password,
          confirmPassword: regData.password,
          preferredName: nick,
          bio: bio,
          quizAnswers: quizAnswers
        };

      try {
        const headers = { 'Content-Type': 'application/json' };
        const obTok = regData.token || getOnboardingToken();
        if (obTok) {
          headers['Authorization'] = `Bearer ${obTok}`;
        }

        let res = await fetch(targetEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });

        let data = await res.json().catch(() => ({}));

        if (!res.ok || !data.success) {
          if (subBtn) {
            subBtn.disabled = false;
            subBtn.textContent = 'Submit / Continue';
          }
          if (res.status === 401) {
            clearOnboardingState();
            const expMsg = 'Your 30-minute sign-up session expired. Please start again.';
            if (typeof window.nxaView === 'function') window.nxaView('ch');
            kit.banner(expMsg, 'bad');
            if (typeof showToast === 'function') showToast(expMsg, 'error');
            return;
          }
          const errorMsg = data.message || `Registration failed (HTTP ${res.status}).`;
          if (data.message && (data.message.toLowerCase().includes('date of birth') || data.message.toLowerCase().includes('dob') || data.message.toLowerCase().includes('birth'))) {
            window.nxlStep(1);
            kit.fieldErr('nxlDob', data.message);
          } else if (data.message && data.message.includes('USN')) {
            window.nxlStep(1);
            kit.fieldErr('nxlUsn', data.message);
          } else {
            kit.banner(errorMsg, 'bad');
          }
          if (typeof showToast === 'function') showToast(errorMsg, 'error');
          return;
        }

        // ========================================================
        // PAGE 4 – BookNexus Home with Authenticated Student Profile
        // ========================================================
        const user = data.data;
        authToken = user.token || (window.__googleOnboardingData && window.__googleOnboardingData.token) || '';
        localStorage.setItem('booknexus_token', authToken);
        localStorage.setItem('currentUser', JSON.stringify(user));

        currentUser = {
          name: user.name,
          rollNo: user.usn,
          email: user.email,
          dept: user.branch || 'Computer Science',
          year: user.semester || '',
          phone: user.mobile || '',
          anonId: user.preferredName || nick || 'Student'
        };
        window.currentUser = currentUser;

        const studentUsn = user.usn || ('USN-' + (user.email || '').split('@')[0].toUpperCase().slice(0, 8));
        if (!window.NX_COLLEGE) window.NX_COLLEGE = {};
        window.NX_COLLEGE[studentUsn] = {
          usn: studentUsn,
          name: user.name,
          email: user.email,
          dept: user.branch || 'Computer Science',
          branch: user.branch || 'Computer Science',
          semester: user.semester || '1',
          college: user.college || 'Engineering Campus',
          phone: user.mobile || user.phone || '',
          dob: user.dob || '',
          secretId: user.preferredName || nick || user.name.split(' ')[0]
        };

        if (typeof window.nxLinkUSN === 'function') {
          window.nxLinkUSN(window.NX_COLLEGE[studentUsn]);
        }

        if (typeof window.nxSessionSet === 'function') {
          window.bnSessionUser = user;
          window.nxSessionSet('student', studentUsn, user.name, user.email);
        }
        document.body.classList.remove('nx-guest');

        clearOnboardingState();

        if (typeof setUserRole === 'function') setUserRole('student');
        if (typeof switchNav === 'function') switchNav('home');
        if (typeof renderNavLinks === 'function') renderNavLinks();
        if (typeof closeModal === 'function') closeModal('authModal');
        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('hidden');

        // Update profile & auth buttons
        const aLbl = document.getElementById('userAuthLabel');
        if (aLbl) aLbl.textContent = 'Sign out';
        const aBtn = document.getElementById('userAuthBtn');
        if (aBtn) aBtn.setAttribute('onclick', 'nxSignOut()');
        const pBtn = document.getElementById('profileBtn');
        if (pBtn) {
          const span = pBtn.querySelector('span:not(.material-symbols-outlined)');
          if (span) span.textContent = user.preferredName || nick || user.name.split(' ')[0];
        }

        // Trigger original shooting star animation & personalized welcome banner
        setTimeout(() => {
          try {
            if (typeof window.nxStarFlight === 'function') {
              window.nxStarFlight('in');
            }
            if (typeof window.nxHello === 'function') {
              window.nxHello(user.preferredName || nick || (user.name ? user.name.split(' ')[0] : 'Student'));
            }
          } catch (e) { }
        }, 350);

        // Refresh original animated homepage displays
        if (typeof gxRender === 'function') gxRender();
        if (typeof renderHomeShelf === 'function') renderHomeShelf();
        if (typeof renderHomeStats === 'function') renderHomeStats();
        if (typeof renderBookGrid === 'function') renderBookGrid();

        if (typeof showToast === 'function') {
          showToast(`Registration complete! Welcome to BookNexus, ${user.preferredName || user.name}.`, 'success');
        }
        if (typeof window.updateNavProfile === 'function') window.updateNavProfile();

      } catch (err) {
        console.error('Onboarding submission error:', err);
        if (subBtn) {
          subBtn.disabled = false;
          subBtn.textContent = 'Submit / Continue';
        }
        kit.banner('Network or server error while saving registration. Please try again.', 'bad');
        if (typeof showToast === 'function') showToast('Could not reach backend database. Please try again.', 'error');
      }
    };

    async function openGoogleSignIn() {
      if (typeof clearGoogleError === 'function') clearGoogleError();

      if (window.location.protocol === 'file:') {
        if (typeof googleError === 'function') {
          googleError('Google Sign-In requires an HTTP server origin. Please open BookNexus on http://localhost:5000 or https://booknexus-lemon.vercel.app');
        } else if (typeof showToast === 'function') {
          showToast('Please open on http://localhost:5000 or Vercel (Google OAuth requires an HTTP origin, not file://)', 'error');
        }
        return;
      }

      // 1. Primary path: trigger Google OAuth account chooser popup directly
      if (tokenClient) {
        try {
          tokenClient.requestAccessToken({ prompt: 'select_account' });
          return;
        } catch (e) {
          console.warn('tokenClient request error:', e);
        }
      }

      // 2. Secondary path: Google One Tap prompt
      if (window.google && window.google.accounts && window.google.accounts.id) {
        try {
          window.google.accounts.id.prompt((notification) => {
            if (!notification) return;
            const skipped = typeof notification.isSkippedMoment === 'function' && notification.isSkippedMoment();
            const dismissed = typeof notification.isNotDisplayed === 'function' && notification.isNotDisplayed();
            if (dismissed || skipped) {
              if (tokenClient) {
                tokenClient.requestAccessToken({ prompt: 'select_account' });
              } else if (typeof googleError === 'function') {
                googleError('Google could not open the account chooser. Please check pop-up settings.');
              }
            }
          });
          return;
        } catch (err) {
          console.warn('Google prompt error:', err.message);
        }
      }

      if (typeof googleError === 'function') {
        googleError('Google sign-in is initializing. Please try again in a moment.');
      }
      if (typeof initGoogleAuth === 'function') initGoogleAuth();
    }
    window.openGoogleSignIn = openGoogleSignIn;
    window.startGoogleOAuth = openGoogleSignIn;

    window.nxlSocial = function (kind) {
      if (kind === 'google') {
        openGoogleSignIn();
      } else if (kind === 'phone') {
        if (typeof window.nxaView === 'function') {
          window.nxaView('ph');
        } else {
          const phForm = document.getElementById('nxaVPh');
          if (phForm) {
            const ch = document.getElementById('nxaVCh');
            if (ch) ch.hidden = true;
            phForm.hidden = false;
            phForm.style.display = 'block';
          }
        }
      }
    };

    window.nxlEmail = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const emInput = document.getElementById('nxlEm');
      const errEl = document.getElementById('nxlEmE');
      const banner = document.getElementById('nxaBanner');
      const showErr = msg => {
        if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
        if (emInput) { emInput.setAttribute('aria-invalid', 'true'); emInput.focus(); }
      };
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
      if (banner) { banner.textContent = ''; banner.hidden = true; }

      const raw = emInput ? emInput.value.trim().toLowerCase() : '';
      if (!raw) return showErr('Enter your email address.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return showErr('Enter a valid email address.');

      const btn = document.getElementById('nxlEmGo');
      const origText = btn ? btn.textContent : 'Continue';
      if (btn) { btn.disabled = true; btn.textContent = 'Checking...'; }

      function openStep1Registration(sData) {
        window.__currentAuthEmail = raw;
        window.__currentAuthStatus = (res.ok && data && data.success) ? (data.status || '') : '';
        const nxa = document.getElementById('nxa');
        if (nxa) nxa.classList.add('nx-roles');
        document.querySelectorAll('#nxa .nxa-seg button').forEach(b => {
          b.setAttribute('aria-pressed', b.dataset.r === 'student' ? 'true' : 'false');
        });
        const nxaUser = document.getElementById('nxaUser');
        if (nxaUser) { nxaUser.hidden = false; nxaUser.style.display = 'block'; }
        const nxaStaff = document.getElementById('nxaStaff');
        if (nxaStaff) nxaStaff.hidden = true;
        const nxaRp = document.getElementById('nxaRp');
        if (nxaRp) nxaRp.hidden = true;
        ['nxaVCh', 'nxaVPh', 'nxaVIn', 'nxaVUp', 'nxaVFp', 'nxaVPw'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.hidden = true;
        });
        const nForm = document.getElementById('nxaVNew');
        if (nForm) {
          nForm.hidden = false;
          nForm.style.display = 'block';
        }
        if (typeof window.nxaView === 'function') {
          try { window.nxaView('nw'); } catch (err) { }
        }
        if (nForm) {
          nForm.hidden = false;
          nForm.style.display = 'block';
        }
        const s1 = document.getElementById('nxlS1');
        if (s1) s1.hidden = false;
        const s2 = document.getElementById('nxlS2');
        if (s2) s2.hidden = true;
        const bk = document.getElementById('nxlBk');
        if (bk) bk.hidden = true;
        const p2 = document.getElementById('nxlP2');
        if (p2) p2.className = '';
        const stepLbl = document.getElementById('nxlStepLbl');
        if (stepLbl) stepLbl.textContent = 'STEP 1 OF 2 · COLLEGE DETAILS';
        const nwBtn = document.getElementById('nxlNwBtn');
        if (nwBtn) nwBtn.textContent = 'Continue';

        const nwChip = document.getElementById('nxlNwEm');
        if (nwChip) nwChip.textContent = raw;
        const s = sData || {};
        const nameInput = document.getElementById('nxlName');
        if (nameInput) nameInput.value = s.name || '';
        const usnInput = document.getElementById('nxlUsn');
        if (usnInput) usnInput.value = s.usn || '';
        const dobInput = document.getElementById('nxlDob');
        if (dobInput) dobInput.value = '';
        const npInput = document.getElementById('nxlNp');
        if (npInput) npInput.value = '';
        const np2Input = document.getElementById('nxlNp2');
        if (np2Input) np2Input.value = '';
        if (typeof window.nxlStep === 'function') window.nxlStep(1);
        const h3 = document.querySelector('#authModal h3');
        if (h3) h3.textContent = 'Create your account';
        const sub = document.getElementById('nxaSub');
        if (sub) sub.textContent = 'Just your name, USN and a password.';
        if (typeof window.nxAuthKit === 'object' && window.nxAuthKit.mountRules) {
          window.nxAuthKit.mountRules('nxlNp', 'nxlNpX');
        }
        setTimeout(() => {
          if (nameInput) nameInput.focus();
        }, 60);
      }

      try {
        const apiBase = window.API_BASE || API_BASE;
        const res = await fetch(`${apiBase}/auth/check-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: raw })
        });
        const data = await res.json().catch(() => ({}));

        window.__currentAuthEmail = raw;

        if (res.ok && data && data.success && (data.status === 'existing' || data.isRegistered === true)) {
          // Existing registered user: show password screen
          const nxaUser = document.getElementById('nxaUser');
          if (nxaUser) nxaUser.hidden = false;
          const nxaStaff = document.getElementById('nxaStaff');
          if (nxaStaff) nxaStaff.hidden = true;
          const nxaRp = document.getElementById('nxaRp');
          if (nxaRp) nxaRp.hidden = true;
          ['nxaVCh', 'nxaVPh', 'nxaVIn', 'nxaVUp', 'nxaVFp', 'nxaVNew'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.hidden = true;
          });
          const pwForm = document.getElementById('nxaVPw');
          if (pwForm) { pwForm.hidden = false; pwForm.style.display = 'block'; }
          if (typeof window.nxaView === 'function') {
            try { window.nxaView('pw'); } catch (err) { }
          }
          if (pwForm) { pwForm.hidden = false; pwForm.style.display = 'block'; }
          const pwChip = document.getElementById('nxlPwEm');
          if (pwChip) pwChip.textContent = raw;
          const usnBadge = document.getElementById('nxlPwUsn');
          const usnRow = document.getElementById('nxlPwUsnRow');
          const usnMissing = document.getElementById('nxlPwUsnMissing');
          const studentUsn = (data && data.data && data.data.usn) ? String(data.data.usn).trim() : (data.maskedUsn ? String(data.maskedUsn).trim() : '');
          window.__currentAuthUsn = studentUsn;

          if (studentUsn) {
            if (usnBadge) usnBadge.textContent = studentUsn;
            if (usnRow) usnRow.style.display = 'flex';
            if (usnMissing) usnMissing.style.display = 'none';
          } else {
            if (usnBadge) usnBadge.textContent = '';
            if (usnRow) usnRow.style.display = 'none';
            if (usnMissing) {
              usnMissing.style.display = 'block';
              usnMissing.textContent = '⚠️ USN not found in records. Please contact the administrator.';
            }
          }
          const h3 = document.querySelector('#authModal h3');
          if (h3) h3.textContent = 'Welcome back';
          const sub = document.getElementById('nxaSub');
          if (sub) sub.textContent = 'Enter your password to continue.';
          const pwInput = document.getElementById('nxlPw');
          if (pwInput) { pwInput.value = ''; setTimeout(() => pwInput.focus(), 60); }
        } else {
          // New student: open Step 1 College Details
          const sData = (data && data.data) || {};
          openStep1Registration(sData);
        }
      } catch (netErr) {
        console.warn('Check email network notice, proceeding to Step 1 registration:', netErr);
        openStep1Registration({});
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    window.nxlPwGo = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const pwInput = document.getElementById('nxlPw');
      const errEl = document.getElementById('nxlPwE');
      const banner = document.getElementById('nxaBanner');
      const email = window.__currentAuthEmail || (document.getElementById('nxlPwEm')?.textContent || '').trim();

      if (!pwInput || !pwInput.value) {
        if (errEl) { errEl.textContent = 'Enter your password.'; errEl.hidden = false; }
        if (pwInput) pwInput.focus();
        return;
      }

      const btn = document.getElementById('nxlPwBtn');
      const origText = btn ? btn.textContent : 'Log in';
      if (btn) { btn.disabled = true; btn.textContent = 'Logging in…'; }

      try {
        const apiBase = window.API_BASE || API_BASE;
        const res = await fetch(`${apiBase}/auth/student/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            password: pwInput.value
          })
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data.success) {
          if (errEl) {
            errEl.textContent = (data && data.message) || 'Incorrect email or password.';
            errEl.hidden = false;
          }
          if (pwInput) { pwInput.focus(); pwInput.select(); }
          return;
        }

        const u = data.data;
        if (u.role === 'librarian' || u.role === 'admin') {
          enterSignedInStaff(u);
        } else {
          enterSignedInStudent(u, `Welcome back, ${u.preferredName || u.name}!`);
        }
      } catch (err) {
        console.error('Login error:', err);
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = (err && err.name === 'TypeError') ? 'Could not reach server. Please check your connection.' : ('Login error: ' + (err.message || 'unexpected error'));
          banner.hidden = false;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    // ============================================================
    // FORGOT PASSWORD FLOW (3 Steps: Email -> 6-Digit OTP -> New Password)
    // ============================================================
    let fpCooldownTimer = null;
    function startFpCooldown(seconds = 60) {
      clearInterval(fpCooldownTimer);
      const resendBtn = document.getElementById('fpResendBtn');
      const cooldownEl = document.getElementById('fpCooldown');
      if (resendBtn) resendBtn.disabled = true;
      if (cooldownEl) {
        cooldownEl.style.display = 'inline';
        cooldownEl.textContent = `(${seconds}s)`;
      }
      let left = seconds;
      fpCooldownTimer = setInterval(() => {
        left--;
        if (left <= 0) {
          clearInterval(fpCooldownTimer);
          if (resendBtn) resendBtn.disabled = false;
          if (cooldownEl) cooldownEl.style.display = 'none';
        } else {
          if (cooldownEl) cooldownEl.textContent = `(${left}s)`;
        }
      }, 1000);
    }

    window.nxaFpStart = function () {
      const email = window.__currentAuthEmail || document.getElementById('nxlPwEm')?.textContent || document.getElementById('nxlEm')?.value || '';
      const fpEmail = document.getElementById('fpEmail');
      if (fpEmail && email) fpEmail.value = email;

      const nxaUser = document.getElementById('nxaUser');
      if (nxaUser) { nxaUser.hidden = false; nxaUser.style.display = 'block'; }
      const nxaStaff = document.getElementById('nxaStaff');
      if (nxaStaff) nxaStaff.hidden = true;
      const nxaRp = document.getElementById('nxaRp');
      if (nxaRp) nxaRp.hidden = true;
      const nxa = document.getElementById('nxa');
      if (nxa) nxa.classList.remove('nx-roles');

      ['nxaVCh', 'nxaVPh', 'nxaVIn', 'nxaVUp', 'nxaVPw', 'nxaVNew'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.hidden = true; el.style.display = 'none'; }
      });

      const fpForm = document.getElementById('nxaVFp');
      if (fpForm) {
        fpForm.hidden = false;
        fpForm.style.display = 'block';
      }

      const s1 = document.getElementById('fpS1'); if (s1) { s1.hidden = false; s1.style.display = 'block'; }
      const s2 = document.getElementById('fpS2'); if (s2) { s2.hidden = true; s2.style.display = 'none'; }
      const s3 = document.getElementById('fpS3'); if (s3) { s3.hidden = true; s3.style.display = 'none'; }

      const h3 = document.querySelector('#authModal h3');
      if (h3) h3.textContent = 'Reset your password';
      const sub = document.getElementById('nxaSub');
      if (sub) sub.textContent = 'Enter your registered college email to receive a 6-digit code.';

      ['fpEmailE', 'fpOtpE', 'fpPwE', 'fpPw2E'].forEach(id => {
        const e = document.getElementById(id);
        if (e) { e.hidden = true; e.textContent = ''; }
      });

      setTimeout(() => {
        if (fpEmail) fpEmail.focus();
      }, 60);
    };

    // Hook nxaView for 'fp'
    const prevNxaView = window.nxaView;
    window.nxaView = function (v) {
      if (v === 'fp') {
        window.nxaFpStart();
        return;
      }
      if (typeof prevNxaView === 'function') return prevNxaView.apply(this, arguments);
    };

    window.nxaFpSendOtp = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const emailInput = document.getElementById('fpEmail');
      const errEl = document.getElementById('fpEmailE');
      const btn = document.getElementById('fpSendBtn');
      const email = emailInput ? emailInput.value.trim().toLowerCase() : '';

      if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        if (errEl) { errEl.textContent = 'Please enter a valid email address.'; errEl.hidden = false; }
        if (emailInput) emailInput.focus();
        return;
      }

      const origText = btn ? btn.textContent : 'Send verification code';
      if (btn) { btn.disabled = true; btn.textContent = 'Sending code…'; }

      try {
        const apiBase = window.API_BASE || API_BASE;
        const res = await fetch(`${apiBase}/auth/student/forgot-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok && res.status !== 200) {
          const msg = data.message || 'Unable to send verification code. Please try again.';
          if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
          return;
        }

        window.__fpEmail = email;
        const chip = document.getElementById('fpChipEm');
        if (chip) chip.textContent = email;

        const s1 = document.getElementById('fpS1'); if (s1) { s1.hidden = true; s1.style.display = 'none'; }
        const s2 = document.getElementById('fpS2'); if (s2) { s2.hidden = false; s2.style.display = 'block'; }
        const h3 = document.querySelector('#authModal h3'); if (h3) h3.textContent = 'Enter verification code';
        const sub = document.getElementById('nxaSub'); if (sub) sub.textContent = `We sent a 6-digit code to ${email}.`;

        startFpCooldown(60);
        const otpInput = document.getElementById('fpOtp');
        if (otpInput) { otpInput.value = ''; setTimeout(() => otpInput.focus(), 60); }
      } catch (err) {
        if (errEl) { errEl.textContent = 'Network problem. Check your connection and try again.'; errEl.hidden = false; }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    window.nxaFpResendOtp = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const email = window.__fpEmail;
      if (!email) return window.nxaFpChangeEmail();
      const resendBtn = document.getElementById('fpResendBtn');
      const errEl = document.getElementById('fpOtpE');
      if (errEl) { errEl.hidden = true; errEl.textContent = ''; }

      if (resendBtn) resendBtn.disabled = true;

      try {
        const apiBase = window.API_BASE || API_BASE;
        const res = await fetch(`${apiBase}/auth/student/forgot-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (errEl) { errEl.textContent = data.message || 'Could not resend code. Please wait.'; errEl.hidden = false; }
          if (resendBtn) resendBtn.disabled = false;
          return;
        }
        startFpCooldown(60);
        if (typeof showToast === 'function') showToast('Verification code resent.', 'info');
      } catch (err) {
        if (errEl) { errEl.textContent = 'Network error. Please try again.'; errEl.hidden = false; }
        if (resendBtn) resendBtn.disabled = false;
      }
    };

    window.nxaFpChangeEmail = function () {
      const s1 = document.getElementById('fpS1'); if (s1) { s1.hidden = false; s1.style.display = 'block'; }
      const s2 = document.getElementById('fpS2'); if (s2) { s2.hidden = true; s2.style.display = 'none'; }
      const s3 = document.getElementById('fpS3'); if (s3) { s3.hidden = true; s3.style.display = 'none'; }
      const h3 = document.querySelector('#authModal h3'); if (h3) h3.textContent = 'Reset your password';
      const sub = document.getElementById('nxaSub'); if (sub) sub.textContent = 'Enter your registered college email to receive a 6-digit code.';
      const emailInput = document.getElementById('fpEmail');
      if (emailInput) setTimeout(() => emailInput.focus(), 60);
    };

    window.nxaFpVerifyOtp = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const otpInput = document.getElementById('fpOtp');
      const errEl = document.getElementById('fpOtpE');
      const btn = document.getElementById('fpVerifyBtn');
      const otp = otpInput ? otpInput.value.trim() : '';

      if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
      if (!otp || !/^\d{6}$/.test(otp)) {
        if (errEl) { errEl.textContent = 'Enter the 6-digit verification code.'; errEl.hidden = false; }
        if (otpInput) otpInput.focus();
        return;
      }

      window.__fpCode = otp;

      // Ensure ALL other forms are strictly hidden
      ['nxaVCh', 'nxaVPh', 'nxaVIn', 'nxaVUp', 'nxaVPw', 'nxaVNew'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.hidden = true; el.style.display = 'none'; }
      });

      const fpForm = document.getElementById('nxaVFp');
      if (fpForm) { fpForm.hidden = false; fpForm.style.display = 'block'; }

      const s1 = document.getElementById('fpS1'); if (s1) { s1.hidden = true; s1.style.display = 'none'; }
      const s2 = document.getElementById('fpS2'); if (s2) { s2.hidden = true; s2.style.display = 'none'; }
      const s3 = document.getElementById('fpS3'); if (s3) { s3.hidden = false; s3.style.display = 'block'; }

      // Populate read-only email and USN
      const resetEm = document.getElementById('fpResetEm');
      if (resetEm) resetEm.textContent = window.__fpEmail || '';

      const resetUsn = document.getElementById('fpResetUsn');
      const resetUsnRow = document.getElementById('fpResetUsnRow');
      const savedUsn = window.__currentAuthUsn || (document.getElementById('nxlPwUsn')?.textContent || '').trim();
      if (savedUsn && resetUsn) {
        resetUsn.textContent = savedUsn;
        if (resetUsnRow) resetUsnRow.style.display = 'flex';
      } else if (resetUsnRow) {
        resetUsnRow.style.display = 'none';
      }

      const h3 = document.querySelector('#authModal h3'); if (h3) h3.textContent = 'Reset Password';
      const sub = document.getElementById('nxaSub'); if (sub) sub.textContent = 'Enter your new password below.';

      if (typeof window.nxAuthKit === 'object' && window.nxAuthKit.mountRules) {
        window.nxAuthKit.mountRules('fpPw', 'fpPwX');
      }

      const pwInput = document.getElementById('fpPw');
      if (pwInput) { pwInput.value = ''; setTimeout(() => pwInput.focus(), 60); }
      const pw2Input = document.getElementById('fpPw2');
      if (pw2Input) { pw2Input.value = ''; }
    };

    window.nxaFpResetPassword = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const pwInput = document.getElementById('fpPw');
      const pw2Input = document.getElementById('fpPw2');
      const errEl = document.getElementById('fpPwE');
      const btn = document.getElementById('fpResetBtn');

      const pw = pwInput ? pwInput.value : '';
      const pw2 = pw2Input ? pw2Input.value : '';

      if (errEl) { errEl.hidden = true; errEl.textContent = ''; }

      if (!pw) {
        if (errEl) { errEl.textContent = 'Enter a new password.'; errEl.hidden = false; }
        if (pwInput) pwInput.focus();
        return;
      }
      if (pw.length < 8 || pw.length > 64) {
        if (errEl) { errEl.textContent = 'Password must be between 8 and 64 characters.'; errEl.hidden = false; }
        if (pwInput) pwInput.focus();
        return;
      }
      if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw) || !/[^A-Za-z0-9]/.test(pw) || /\s/.test(pw)) {
        if (errEl) { errEl.textContent = 'Password must have uppercase, lowercase, number, special character and no spaces.'; errEl.hidden = false; }
        if (pwInput) pwInput.focus();
        return;
      }
      if (pw !== pw2) {
        if (errEl) { errEl.textContent = 'Passwords do not match.'; errEl.hidden = false; }
        if (pw2Input) pw2Input.focus();
        return;
      }

      const origText = btn ? btn.textContent : 'Reset password';
      if (btn) { btn.disabled = true; btn.textContent = 'Resetting password…'; }

      try {
        const apiBase = window.API_BASE || API_BASE;
        const res = await fetch(`${apiBase}/auth/student/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: window.__fpEmail,
            code: window.__fpCode,
            password: pw
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          const msg = data.message || 'Could not reset password. Please try again.';
          if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
          return;
        }

        // Success!
        if (typeof showToast === 'function') {
          showToast('Password reset successful! Please log in with your new password.', 'success');
        }

        const savedEmail = window.__fpEmail;
        window.__fpEmail = null;
        window.__fpResetToken = null;

        // Cleanly hide the Forgot Password form and clear inputs
        const fpForm = document.getElementById('nxaVFp');
        if (fpForm) { fpForm.hidden = true; fpForm.style.display = 'none'; }
        if (pwInput) pwInput.value = '';
        if (pw2Input) pw2Input.value = '';

        if (savedEmail) {
          window.__currentAuthEmail = savedEmail;
          const emInput = document.getElementById('nxlEm');
          if (emInput) emInput.value = savedEmail;
          const banner = document.getElementById('nxaBanner');
          if (banner) {
            banner.className = 'nxa-banner ok';
            banner.textContent = 'Password reset successfully. Sign in with your new password.';
            banner.hidden = false;
          }
          if (typeof window.nxlEmail === 'function') {
            window.nxlEmail({ preventDefault: () => {} });
          } else {
            window.nxlBack();
          }
        } else {
          window.nxlBack();
        }
      } catch (err) {
        if (errEl) { errEl.textContent = 'Network error. Please try again.'; errEl.hidden = false; }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    // Background sync to backend when signed in
    const origFinishStudent = window.finishStudent;
    if (typeof origFinishStudent === 'function') {
      window.finishStudent = function (rec) {
        if (rec) {
          try {
            currentUser = {
              name: rec.name,
              rollNo: rec.usn,
              email: rec.email,
              dept: rec.dept || '',
              year: rec.year || '',
              phone: rec.phone || '',
              anonId: rec.secretId || ('ID-' + (rec.usn || '').slice(-3))
            };
          } catch (e) { }
        }
        if (rec && rec.token) {
          authToken = rec.token;
          localStorage.setItem('booknexus_token', authToken);
          return origFinishStudent.apply(this, arguments);
        }
        return origFinishStudent.apply(this, arguments);
      };
    }

    // -------------------------------------------------------------
    // BookNexus Complete Auth & Interactive Onboarding Quiz System
    // -------------------------------------------------------------
    const NX_QUIZ_QUESTIONS = [
      {
        id: 0,
        q: "What pulls you into a book?",
        opts: [
          { key: "a", text: "A story to get lost in" },
          { key: "b", text: "Something real that happened" },
          { key: "c", text: "How things work & tech logic" },
          { key: "d", text: "Ideas that change how I think" },
          { key: "e", text: "Ways to improve my life & habits" },
          { key: "f", text: "Clear explanations for my course" }
        ]
      },
      {
        id: 1,
        q: "It's midnight and the library is yours. Where do you wander?",
        opts: [
          { key: "a", text: "Fantasy, novels and classics" },
          { key: "b", text: "Old maps, history & dusty archives" },
          { key: "c", text: "Circuit boards and lab manuals" },
          { key: "d", text: "A quiet corner with big questions" },
          { key: "e", text: "A study desk piled with course notes" },
          { key: "f", text: "The self-growth & mindset shelf" }
        ]
      },
      {
        id: 2,
        q: "Which subjects do you enjoy most?",
        opts: [
          { key: "a", text: "Numbers, algorithms and logic" },
          { key: "b", text: "Machines and building physical things" },
          { key: "c", text: "The past, biographies & its people" },
          { key: "d", text: "Life, consciousness & the universe" },
          { key: "e", text: "Language, fiction & storytelling" },
          { key: "f", text: "The human mind & productivity" }
        ]
      },
      {
        id: 3,
        q: "Who would you invite to dinner?",
        opts: [
          { key: "a", text: "A scientist who just made a breakthrough" },
          { key: "b", text: "A historian with captivating stories" },
          { key: "c", text: "A philosopher who loves rigorous debate" },
          { key: "d", text: "A visionary founder who built an empire" },
          { key: "e", text: "An engineer with a toolbox of inventions" },
          { key: "f", text: "A novelist with an unexpected plot twist" }
        ]
      },
      {
        id: 4,
        q: "A free rainy afternoon. What are you doing?",
        opts: [
          { key: "a", text: "Curled up with an immersive fiction novel" },
          { key: "b", text: "Exploring a deep documentary and researching" },
          { key: "c", text: "Writing code or solving logic puzzles" },
          { key: "d", text: "Reflecting, journaling and strategic planning" },
          { key: "e", text: "Taking something apart to see how it works" },
          { key: "f", text: "Reading a biography of someone inspirational" }
        ]
      },
      {
        id: 5,
        q: "What do you usually read for?",
        opts: [
          { key: "a", text: "College exams and core textbooks" },
          { key: "b", text: "Practical engineering & tech skills" },
          { key: "c", text: "Personal growth & career leadership" },
          { key: "d", text: "Escape, recreation & imagination" },
          { key: "e", text: "Curiosity across science and humanity" }
        ]
      }
    ];

    window.__suQuizAnswers = {};
    window.__obQuizAnswers = {};

    function renderInteractiveQuiz(containerId, progressId, errorId, answerStore) {
      const container = document.getElementById(containerId);
      if (!container) return;
      container.innerHTML = '';

      NX_QUIZ_QUESTIONS.forEach((qItem, idx) => {
        const qBox = document.createElement('div');
        qBox.className = 'p-3 bg-brand-ivory/90 dark:bg-brand-darkSurface/90 rounded-2xl border border-brand-rosewood/15 text-left';

        const qTitle = document.createElement('div');
        qTitle.className = 'text-xs font-bold text-brand-rosewood dark:text-white mb-2 flex items-center justify-between';
        qTitle.innerHTML = `<span><strong class="text-brand-gold">Q${idx + 1}.</strong> ${qItem.q}</span><span id="${containerId}_check_${idx}" class="text-[10px] text-gray-400">${answerStore[idx] ? '✓ Selected' : 'Required'}</span>`;
        qBox.appendChild(qTitle);

        const grid = document.createElement('div');
        grid.className = 'grid grid-cols-1 sm:grid-cols-2 gap-2';

        qItem.opts.forEach(opt => {
          const btn = document.createElement('button');
          btn.type = 'button';
          const isSelected = answerStore[idx] === opt.key;
          btn.className = `p-2 rounded-xl text-xs text-left transition-all border flex items-center gap-2 ${isSelected
            ? 'border-brand-rosewood bg-brand-rosewood/15 text-brand-rosewood font-bold shadow-sm'
            : 'border-brand-rosewood/10 hover:border-brand-rosewood/30 bg-white/70 text-gray-700'
            }`;
          btn.innerHTML = `<span class="w-4 h-4 rounded-full border border-current flex items-center justify-center text-[10px] shrink-0 ${isSelected ? 'bg-brand-rosewood text-white' : ''}">${opt.key.toUpperCase()}</span><span class="truncate">${opt.text}</span>`;
          btn.onclick = () => {
            answerStore[idx] = opt.key;
            saveOnboardingDraft({ obQuizAnswers: window.__obQuizAnswers, suQuizAnswers: window.__suQuizAnswers });
            const errEl = document.getElementById(errorId);
            if (errEl) errEl.hidden = true;
            renderInteractiveQuiz(containerId, progressId, errorId, answerStore);
          };
          grid.appendChild(btn);
        });

        qBox.appendChild(grid);
        container.appendChild(qBox);
      });

      // Update progress
      const answeredCount = Object.keys(answerStore).length;
      const progEl = document.getElementById(progressId);
      if (progEl) {
        progEl.textContent = answeredCount === 6 ? '6/6 answered ✓' : `${answeredCount}/6 answered`;
        progEl.className = answeredCount === 6 ? 'text-[11px] font-bold text-green-700' : 'text-[11px] font-medium text-brand-rosewood/80';
      }
    }

    window.ensureSuQuizRendered = function () {
      renderInteractiveQuiz('suQuizContainer', 'suQuizProgress', 'suQuizE', window.__suQuizAnswers);
    };

    window.ensureObQuizRendered = function () {
      renderInteractiveQuiz('obQuizContainer', 'obQuizProgress', 'obQuizE', window.__obQuizAnswers);
    };

    // Direct student USN login hook connected to MongoDB Backend
    window.nxaDoIn = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const usnInput = document.getElementById('siUsn');
      const pwInput = document.getElementById('siPw');
      const btn = document.getElementById('siGo');
      const banner = document.getElementById('nxaBanner');
      const errEl = document.getElementById('siPwE');

      if (errEl) errEl.hidden = true;
      if (banner) { banner.hidden = true; banner.textContent = ''; }

      const usn = (usnInput ? usnInput.value : '').trim().toUpperCase();
      const pw = pwInput ? pwInput.value : '';

      if (!usn) {
        if (errEl) { errEl.textContent = 'Please enter your student USN.'; errEl.hidden = false; }
        return;
      }
      if (!pw) {
        if (errEl) { errEl.textContent = 'Please enter your password.'; errEl.hidden = false; }
        return;
      }

      const origText = btn ? btn.textContent : 'Sign in';
      if (btn) { btn.disabled = true; btn.textContent = 'Authenticating…'; }

      try {
        const res = await fetch(`${API_BASE}/auth/student/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: usn, password: pw })
        });
        const json = await res.json();

        if (json.success && json.data) {
          const studentData = json.data;
          authToken = studentData.token;
          localStorage.setItem('booknexus_token', authToken);
          localStorage.setItem('bookhive_token', authToken);
          localStorage.setItem('currentUser', JSON.stringify(studentData));
          localStorage.setItem('bookhive_user', JSON.stringify(studentData));
          sessionStorage.setItem('booknexus_token', authToken);
          sessionStorage.setItem('currentUser', JSON.stringify(studentData));
          window.currentUser = studentData;
          window.bnSessionUser = studentData;
          window.currentRole = 'student';

          if (pwInput) pwInput.value = '';
          if (typeof closeModal === 'function') closeModal('authModal');
          if (typeof origFinishStudent === 'function') origFinishStudent(studentData);
          if (typeof window.nxSessionSet === 'function') window.nxSessionSet('student', studentData.usn || studentData._id, studentData.name, studentData.email);
          if (typeof showToast === 'function') showToast(`Welcome back, ${studentData.name || studentData.usn}!`, 'success');
          if (typeof updateNavProfile === 'function') updateNavProfile();
          if (typeof switchNav === 'function') switchNav('dashboard');
          if (typeof window.fetchLiveRentalsAndSync === 'function') window.fetchLiveRentalsAndSync();
          if (typeof window.fetchLiveTransactions === 'function') window.fetchLiveTransactions();
          return;
        } else if (json.needsOnboarding) {
          // Incomplete student account -> redirect to complete onboarding
          setOnboardingToken(json.data?.token || '');
          saveOnboardingDraft({ flow: 'onboard', usn });
          if (document.getElementById('obUsn')) document.getElementById('obUsn').value = usn;
          if (typeof window.nxaView === 'function') window.nxaView('onboard');
          if (typeof showToast === 'function') showToast('Please complete student onboarding and reading quiz.', 'info');
          return;
        } else {
          if (errEl) {
            errEl.textContent = json.message || 'Invalid USN or password.';
            errEl.hidden = false;
          }
          if (banner) {
            banner.className = 'nxa-banner bad';
            banner.textContent = json.message || 'Invalid USN or password.';
            banner.hidden = false;
          }
        }
      } catch (netErr) {
        console.error('USN Login API error:', netErr);
        if (errEl) {
          errEl.textContent = 'Server connection error. Please try again.';
          errEl.hidden = false;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    // New Student Registration Submission Hook
    window.nxaDoUp = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const banner = document.getElementById('nxaBanner');
      const quizErr = document.getElementById('suQuizE');
      const btn = document.getElementById('suGo');
      if (banner) { banner.hidden = true; banner.textContent = ''; }
      if (quizErr) quizErr.hidden = true;

      const name = (document.getElementById('suName')?.value || '').trim();
      const usn = (document.getElementById('suUsn')?.value || '').trim().toUpperCase();
      const dob = (document.getElementById('suDob')?.value || '').trim();
      const email = (document.getElementById('suEmail')?.value || '').trim().toLowerCase();
      const phone = (document.getElementById('suPhone')?.value || '').trim();
      const dept = document.getElementById('suDept')?.value || 'Computer Science and Business Systems';
      const sem = document.getElementById('suSem')?.value || 'Semester 6';
      const pw = document.getElementById('suPw')?.value || '';
      const pw2 = document.getElementById('suPw2')?.value || '';

      if (!name || !usn || !email || !dob || !pw || !pw2) {
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Please fill in all required fields (Name, USN, DOB, Email, Password).';
          banner.hidden = false;
        }
        return;
      }

      if (pw !== pw2) {
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Passwords do not match.';
          banner.hidden = false;
        }
        return;
      }

      if (pw.length < 6) {
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Password must be at least 6 characters long.';
          banner.hidden = false;
        }
        return;
      }

      const answeredKeys = Object.keys(window.__suQuizAnswers || {});
      if (answeredKeys.length < 6) {
        if (quizErr) {
          quizErr.textContent = `Please answer all 6 quiz questions to calculate your personalized recommendations (${answeredKeys.length}/6 completed).`;
          quizErr.hidden = false;
        }
        return;
      }

      const origText = btn ? btn.textContent : 'Create Account';
      if (btn) { btn.disabled = true; btn.textContent = 'Creating Account & Preferences…'; }

      try {
        const payload = {
          name,
          usn,
          dob,
          email,
          phone: phone || '',
          branch: 'Computer Science and Business Systems',
          department: dept || 'Computer Science and Business Systems',
          college: 'Malnad college of engineering',
          semester: sem || 'Semester 6',
          password: pw,
          confirmPassword: pw2,
          quizAnswers: window.__suQuizAnswers
        };

        // 1. Initiate registration verification code via /student/register/start
        const startRes = await fetch(`${API_BASE}/auth/student/register/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, usn })
        });
        const startJson = await startRes.json().catch(() => ({}));
        if (!startRes.ok || !startJson.success) {
          if (banner) {
            banner.className = 'nxa-banner bad';
            banner.textContent = startJson.message || 'Registration start failed.';
            banner.hidden = false;
          }
          return;
        }

        // 2. Prompt for verification code
        let code = window.prompt("A 6-digit verification code was sent to " + email + ". Enter the code to verify your college registration:");
        code = (code || '').trim();
        if (!code || !/^\d{6}$/.test(code)) {
          if (banner) {
            banner.className = 'nxa-banner bad';
            banner.textContent = 'A valid 6-digit verification code is required to complete registration.';
            banner.hidden = false;
          }
          return;
        }

        // 3. Verify code via /student/register/verify
        const verifyRes = await fetch(`${API_BASE}/auth/student/register/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, usn, code, name, dob, password: pw })
        });
        const verifyJson = await verifyRes.json().catch(() => ({}));
        if (!verifyRes.ok || !verifyJson.success) {
          if (banner) {
            banner.className = 'nxa-banner bad';
            banner.textContent = verifyJson.message || 'Verification failed. Please check your code.';
            banner.hidden = false;
          }
          return;
        }

        const onboardingToken = verifyJson.data?.token || verifyJson.onboardingToken;
        setOnboardingToken(onboardingToken);

        // 4. Complete registration via /register-step2
        const defaultQuiz = { 0: ["a"], 1: ["a"], 2: ["a"], 3: ["a"], 4: ["a"], 5: ["a"] };
        const step2Res = await fetch(`${API_BASE}/auth/register-step2`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + onboardingToken
          },
          body: JSON.stringify({
            preferredName: name.split(' ')[0] || 'Reader',
            bio: 'Student at ' + college,
            quizAnswers: window.__suQuizAnswers || defaultQuiz
          })
        });
        const json = await step2Res.json().catch(() => ({}));

        if (json.success && json.data) {
          clearOnboardingState();
          const studentData = json.data.user || json.data;
          authToken = json.data.token || '';
          localStorage.setItem('booknexus_token', authToken);
          localStorage.setItem('bookhive_token', authToken);
          localStorage.setItem('currentUser', JSON.stringify(studentData));
          sessionStorage.setItem('booknexus_token', authToken);
          sessionStorage.setItem('currentUser', JSON.stringify(studentData));
          window.currentUser = studentData;
          window.bnSessionUser = studentData;
          window.currentRole = 'student';

          if (typeof closeModal === 'function') closeModal('authModal');
          if (typeof origFinishStudent === 'function') origFinishStudent(studentData);
          if (typeof window.nxSessionSet === 'function') window.nxSessionSet('student', studentData.usn || studentData._id, studentData.name, studentData.email);
          if (typeof showToast === 'function') showToast(`Account created! Welcome to BookNexus, ${studentData.name}!`, 'success');
          if (typeof updateNavProfile === 'function') updateNavProfile();
          if (typeof switchNav === 'function') switchNav('dashboard');
          if (typeof window.fetchLiveRentalsAndSync === 'function') window.fetchLiveRentalsAndSync();
          if (typeof window.fetchLiveTransactions === 'function') window.fetchLiveTransactions();
          return;
        } else {
          if (banner) {
            banner.className = 'nxa-banner bad';
            banner.textContent = json.message || 'Registration failed. Please check your details.';
            banner.hidden = false;
          }
        }
      } catch (apiErr) {
        console.error('Registration API error:', apiErr);
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Server is waking up. Please wait and try again.';
          banner.hidden = false;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    // Google Student Onboarding Completion Hook
    window.nxaDoOnboard = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const banner = document.getElementById('nxaBanner');
      const quizErr = document.getElementById('obQuizE');
      const btn = document.getElementById('obGo');
      if (banner) { banner.hidden = true; banner.textContent = ''; }
      if (quizErr) quizErr.hidden = true;

      const usn = (document.getElementById('obUsn')?.value || '').trim().toUpperCase();
      const dob = (document.getElementById('obDob')?.value || '').trim();
      const phone = (document.getElementById('obPhone')?.value || '').trim();
      const dept = document.getElementById('obDept')?.value || 'Computer Science and Business Systems';
      const sem = document.getElementById('obSem')?.value || 'Semester 6';

      if (!usn || !dob) {
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Please enter your student USN and select your Date of Birth.';
          banner.hidden = false;
        }
        return;
      }

      const answeredKeys = Object.keys(window.__obQuizAnswers || {});
      if (answeredKeys.length < 6) {
        if (quizErr) {
          quizErr.textContent = `Please answer all 6 quiz questions to discover your personalized book recommendations (${answeredKeys.length}/6 completed).`;
          quizErr.hidden = false;
        }
        return;
      }

      const token = getOnboardingToken() || authToken;
      if (!token) {
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Your 30-minute sign-up session expired. Please start again.';
          banner.hidden = false;
        }
        return;
      }

      const origText = btn ? btn.textContent : 'Complete Profile';
      if (btn) { btn.disabled = true; btn.textContent = 'Saving Profile & Calculating Genres…'; }

      try {
        const payload = {
          usn,
          phone,
          department: dept,
          semester: sem,
          quizAnswers: window.__obQuizAnswers
        };

        const res = await fetch(`${API_BASE}/auth/complete-onboarding`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify(payload)
        });
        const json = await res.json();

        if (json.success && json.data) {
          clearOnboardingState();
          const studentData = json.data.user || json.data;
          authToken = json.data.token || token;
          localStorage.setItem('booknexus_token', authToken);
          localStorage.setItem('bookhive_token', authToken);
          localStorage.setItem('currentUser', JSON.stringify(studentData));
          sessionStorage.setItem('booknexus_token', authToken);
          sessionStorage.setItem('currentUser', JSON.stringify(studentData));
          window.currentUser = studentData;
          window.bnSessionUser = studentData;
          window.currentRole = 'student';

          if (typeof closeModal === 'function') closeModal('authModal');
          if (typeof origFinishStudent === 'function') origFinishStudent(studentData);
          if (typeof window.nxSessionSet === 'function') window.nxSessionSet('student', studentData.usn || studentData._id, studentData.name, studentData.email);
          if (typeof showToast === 'function') showToast(`Onboarding complete! Welcome, ${studentData.name}!`, 'success');
          if (typeof updateNavProfile === 'function') updateNavProfile();
          if (typeof switchNav === 'function') switchNav('dashboard');
          if (typeof window.fetchLiveRentalsAndSync === 'function') window.fetchLiveRentalsAndSync();
          if (typeof window.fetchLiveTransactions === 'function') window.fetchLiveTransactions();
          return;
        } else {
          if (banner) {
            banner.className = 'nxa-banner bad';
            banner.textContent = json.message || 'Onboarding completion failed.';
            banner.hidden = false;
          }
        }
      } catch (err) {
        console.error('Complete onboarding API error:', err);
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Network error during onboarding. Please try again.';
          banner.hidden = false;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    window.nxaRole = function (r) {
      const role = r || 'student';
      if (role !== 'student' && !window.__currentAuthEmail) {
        if (typeof window.nxaView === 'function') window.nxaView('ch');
        return;
      }
      const nxa = document.getElementById('nxa');
      if (nxa && window.__currentAuthEmail) nxa.classList.add('nx-roles');
      window.nxaR = role;
      document.querySelectorAll('#nxa .nxa-seg button').forEach(b => {
        b.setAttribute('aria-pressed', b.dataset.r === role ? 'true' : 'false');
      });
      const nxaUser = document.getElementById('nxaUser');
      const nxaStaff = document.getElementById('nxaStaff');
      const nxaRp = document.getElementById('nxaRp');
      const rpEm = document.getElementById('nxlRpEm');
      if (rpEm && window.__currentAuthEmail) rpEm.textContent = window.__currentAuthEmail;
      const banner = document.getElementById('nxaBanner');
      if (banner) { banner.hidden = true; banner.textContent = ''; }
      if (role === 'student') {
        if (nxaUser) { nxaUser.hidden = false; nxaUser.style.display = 'block'; }
        if (nxaStaff) { nxaStaff.hidden = true; nxaStaff.style.display = 'none'; }
        if (nxaRp) nxaRp.hidden = true;
        if (window.__currentAuthEmail && typeof window.nxlEmail === 'function') {
          const pwForm = document.getElementById('nxaVPw');
          const nwForm = document.getElementById('nxaVNew');
          if (pwForm && window.__currentAuthStatus === 'existing') {
            pwForm.hidden = false; pwForm.style.display = 'block';
            if (nwForm) { nwForm.hidden = true; nwForm.style.display = 'none'; }
          } else if (nwForm) {
            nwForm.hidden = false; nwForm.style.display = 'block';
            if (pwForm) { pwForm.hidden = true; pwForm.style.display = 'none'; }
          }
        }
        return;
      }
      if (nxaUser) { nxaUser.hidden = true; nxaUser.style.display = 'none'; }
      if (nxaStaff) { nxaStaff.hidden = false; nxaStaff.style.display = 'block'; }
      if (nxaRp) nxaRp.hidden = false;
      const stV1 = document.getElementById('nxaVSt');
      const stV2 = document.getElementById('nxaVSt2');
      const stFp = document.getElementById('stFp');
      if (stV1) { stV1.hidden = false; stV1.style.display = 'block'; }
      if (stV2) stV2.hidden = true;
      if (stFp) stFp.hidden = true;
      const roleTitle = role === 'librarian' ? 'Librarian' : 'Admin';
      const h3 = document.querySelector('#authModal h3');
      if (h3) h3.textContent = roleTitle + ' Sign In';
      const sub = document.getElementById('nxaSub');
      if (sub) sub.textContent = role === 'librarian' ? 'Open the Librarian desk to record borrows, returns and fines.' : 'Open the Admin desk to manage users, rentals and escrow.';
      const stGo = document.getElementById('stGo');
      if (stGo) stGo.textContent = 'Sign in as ' + roleTitle;
      const stId = document.getElementById('stId');
      if (stId) { stId.placeholder = role === 'librarian' ? 'e.g. LIB-001' : 'e.g. ADMIN-001'; stId.focus(); }
    };

    // Staff role-login is handled centrally by window.nxaDoSt
    window.nxaDoSt = async function (e) {
      if (e && e.preventDefault) e.preventDefault();
      const idInput = document.getElementById('stId');
      const pwInput = document.getElementById('stPw');
      const errEl = document.getElementById('stIdE');
      const pwErrEl = document.getElementById('stPwE');
      const btn = document.getElementById('stGo');
      const banner = document.getElementById('nxaBanner');

      if (errEl) errEl.hidden = true;
      if (pwErrEl) pwErrEl.hidden = true;
      if (banner) { banner.hidden = true; banner.textContent = ''; }

      const rawId = (idInput ? idInput.value : '').trim();
      const pw = pwInput ? pwInput.value : '';
      const role = window.nxaR || 'librarian';

      if (!rawId) {
        if (errEl) { errEl.textContent = 'Enter your staff ID or college email.'; errEl.hidden = false; }
        return;
      }
      if (!pw) {
        if (pwErrEl) { pwErrEl.textContent = 'Enter your password.'; pwErrEl.hidden = false; }
        return;
      }

      const origText = btn ? btn.textContent : 'Sign in';
      if (btn) { btn.disabled = true; btn.textContent = 'Signing in…'; }

      try {
        const isEmail = rawId.includes('@');
        const email = isEmail ? rawId.toLowerCase() : (window.__currentAuthEmail || `${rawId.toLowerCase()}@college.edu`);
        const isAdm = role === 'admin' || rawId.toUpperCase().startsWith('ADM');
        const endpoint = isAdm ? `${API_BASE}/auth/admin/login` : `${API_BASE}/auth/librarian/login`;
        const payload = isAdm
          ? { email, adminId: rawId, password: pw }
          : { email, librarianId: rawId, password: pw };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data.success) {
          const msg = (data && data.message) || 'Invalid staff credentials.';
          if (pwErrEl) { pwErrEl.textContent = msg; pwErrEl.hidden = false; }
          return;
        }

        const u = data.data;
        authToken = u.token;
        localStorage.setItem('booknexus_token', u.token);
        localStorage.setItem('currentUser', JSON.stringify(u));
        enterSignedInStaff(u);
      } catch (err) {
        if (banner) {
          banner.className = 'nxa-banner bad';
          banner.textContent = 'Sign-in failed: ' + (err.message || 'unexpected error');
          banner.hidden = false;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
      }
    };

    function checkSetPasswordHash() {
      const hash = window.location.hash || '';
      const match = hash.match(/^#set-password=([a-f0-9]{64})/i);
      if (match) {
        const token = match[1];
        try {
          history.replaceState(null, "", window.location.pathname + window.location.search);
        } catch (e) {}
        openSetPasswordModal(token);
      }
    }

    function openSetPasswordModal(token) {
      let modal = document.getElementById('setPasswordModal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'setPasswordModal';
        modal.className = 'fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4';
        modal.style.zIndex = '200';
        modal.innerHTML = `
          <div class="bg-brand-ivory dark:bg-zinc-900 rounded-3xl max-w-md w-full p-6 sm:p-8 relative border border-brand-rosewood/20 dark:border-zinc-800 shadow-2xl">
            <h3 class="text-xl font-bold mb-2 text-center text-brand-burgundy dark:text-brand-rosewood">Set Your Account Password</h3>
            <p class="text-sm text-zinc-600 dark:text-zinc-400 mb-6 text-center">Enter a new secure password (at least 8 characters).</p>
            <form id="setPasswordForm" class="space-y-4">
              <div>
                <label class="block text-xs font-bold uppercase tracking-wider mb-1 text-zinc-500">New Password</label>
                <input type="password" id="setPwInput" class="w-full px-3 py-2 border rounded-xl dark:bg-zinc-800 dark:border-zinc-700 bg-white" required minlength="8" maxlength="72">
              </div>
              <div>
                <label class="block text-xs font-bold uppercase tracking-wider mb-1 text-zinc-500">Confirm Password</label>
                <input type="password" id="setPwConfirmInput" class="w-full px-3 py-2 border rounded-xl dark:bg-zinc-800 dark:border-zinc-700 bg-white" required minlength="8" maxlength="72">
              </div>
              <p id="setPwErr" class="text-xs text-red-500 hidden"></p>
              <p id="setPwSuccess" class="text-xs text-emerald-600 hidden"></p>
              <button type="submit" id="setPwSubmitBtn" class="w-full py-2.5 px-4 bg-brand-burgundy hover:bg-brand-burgundy/90 text-white font-bold rounded-xl transition">Save Password</button>
            </form>
          </div>
        `;
        document.body.appendChild(modal);

        const form = document.getElementById('setPasswordForm');
        form.onsubmit = async (e) => {
          e.preventDefault();
          const p1 = document.getElementById('setPwInput').value;
          const p2 = document.getElementById('setPwConfirmInput').value;
          const errEl = document.getElementById('setPwErr');
          const succEl = document.getElementById('setPwSuccess');
          const btn = document.getElementById('setPwSubmitBtn');

          errEl.classList.add('hidden');
          succEl.classList.add('hidden');

          if (p1 !== p2) {
            errEl.textContent = 'Passwords do not match.';
            errEl.classList.remove('hidden');
            return;
          }

          btn.disabled = true;
          btn.textContent = 'Saving…';
          try {
            const res = await fetch(`${API_BASE}/auth/set-password`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token, password: p1 })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
              errEl.textContent = data.message || 'Failed to set password. Link may be expired.';
              errEl.classList.remove('hidden');
              btn.disabled = false;
              btn.textContent = 'Save Password';
              return;
            }

            succEl.textContent = 'Password set successfully! Opening sign-in…';
            succEl.classList.remove('hidden');
            setTimeout(() => {
              modal.classList.add('hidden');
              modal.style.display = 'none';
              if (typeof openModal === 'function') openModal('authModal');
            }, 1500);
          } catch (err) {
            errEl.textContent = err.message || 'Network error.';
            errEl.classList.remove('hidden');
            btn.disabled = false;
            btn.textContent = 'Save Password';
          }
        };
      } else {
        modal.classList.remove('hidden');
        modal.style.display = 'flex';
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('load', checkSetPasswordHash);
      window.addEventListener('hashchange', checkSetPasswordHash);
      checkSetPasswordHash();
    }
  }

  function hookRentalBlockchain() {
    const origRequestRental = window.requestRental;
    window.requestRental = async function (bookId) {
      if (origRequestRental) origRequestRental.call(this, bookId);

      try {
        const book = booksData.find(b => b.id === bookId);
        const bookMongoId = (book && book.backendId) ? book.backendId : null;
        if (authToken && bookMongoId) {
          const res = await fetch(`${API_BASE}/rentals`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + authToken
            },
            body: JSON.stringify({ bookId: bookMongoId })
          });
          const rentData = await res.json();
          if (rentData.success && rentData.data) {
            console.log('✅ Rental saved to MongoDB backend. Rental ID:', rentData.data._id);
            if (typeof showToast === 'function') showToast('Rental request recorded on database and blockchain!', 'success');
          }
        }
      } catch (err) {
        console.warn('Backend rental record note:', err.message);
      }
    };
  }

  let cachedNotifications = [];

  window.closeEmailPreview = function () {
    const modal = document.getElementById('emailPreviewModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
  };

  window.openEmailPreview = function (index) {
    const notif = cachedNotifications[index];
    if (!notif) return;
    const modal = document.getElementById('emailPreviewModal');
    const subjEl = document.getElementById('emailPreviewSubject');
    const recipEl = document.getElementById('emailPreviewRecipient');
    const dateEl = document.getElementById('emailPreviewDate');
    const bodyEl = document.getElementById('emailPreviewBody');

    if (subjEl) subjEl.textContent = notif.subject || notif.title || 'Email Notification';
    if (recipEl) recipEl.textContent = 'To: ' + (notif.userEmail || (currentUser && currentUser.email) || '');
    if (dateEl) dateEl.textContent = notif.createdAt ? new Date(notif.createdAt).toLocaleString() : 'Just now';
    if (bodyEl) {
      bodyEl.innerHTML = notif.html ? sanitizeEmailHtml(notif.html) : `<p>${escapeHtml(notif.preview || notif.title)}</p>`;
    }
    if (modal) {
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    }
  };

  window.testAllEmailNotifications = async function () {
    const token = getAuthToken();
    const targetEmail = (currentUser && currentUser.email) ? currentUser.email : '';
    if (!token || !targetEmail) {
      if (typeof showToast === 'function') showToast('Please sign in to send email notifications.', 'warning');
      return;
    }
    const targetName = (currentUser && currentUser.name) ? currentUser.name : targetEmail.split('@')[0];
    if (typeof showToast === 'function') showToast(`Triggering lifecycle emails for ${targetEmail}...`, 'info');

    try {
      const res = await fetch(`${API_BASE}/notifications/test-all`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({ email: targetEmail, name: targetName })
      });
      const data = await res.json();
      if (data && data.success) {
        if (typeof showToast === 'function') {
          showToast(`✅ All 8 lifecycle emails sent to ${targetEmail}!`, 'success');
        }
        await fetchLiveNotifications();
      }
    } catch (err) {
      console.warn('Test all notifications warning:', err.message);
    }
  };

  async function fetchLiveNotifications() {
    try {
      const token = getAuthToken();
      if (!token) {
        cachedNotifications = [];
        return;
      }
      const res = await fetch(`${API_BASE}/notifications`, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      if (!res.ok) return;
      const json = await res.json();
      if (json && json.success && Array.isArray(json.data)) {
        cachedNotifications = json.data;
        const c = document.getElementById('notificationsList');
        const badge = document.getElementById('notifBadge');
        const cnt = document.getElementById('notifCountText');

        if (cnt) cnt.innerText = `${json.data.length} Notifications`;
        if (badge) {
          badge.innerText = json.data.length;
          badge.style.display = json.data.length > 0 ? 'flex' : 'none';
        }

        if (json.data.length === 0) {
          if (c) {
            c.innerHTML = `
              <div class="py-12 px-4 text-center">
                <span class="material-symbols-outlined text-4xl text-gray-400 mb-2">notifications_none</span>
                <p class="text-sm font-bold text-brand-rosewood dark:text-gray-200">No notifications yet</p>
                <p class="text-xs text-gray-500 mt-1">When you borrow, rent, or return books, activity alerts will appear here.</p>
              </div>`;
          }
          return;
        }

        if (c) {
          const typeIcons = {
            sign_in: { icon: 'lock', color: 'text-emerald-700 bg-emerald-50 border-emerald-200', label: 'Sign-In Alert' },
            welcome: { icon: 'waving_hand', color: 'text-emerald-700 bg-emerald-50 border-emerald-200', label: 'Welcome' },
            book_buying: { icon: 'shopping_bag', color: 'text-amber-800 bg-amber-50 border-amber-200', label: 'Order Placed' },
            rental_request: { icon: 'hourglass_empty', color: 'text-amber-600 bg-amber-50 border-amber-200', label: 'Rental Requested' },
            rental_rejected: { icon: 'cancel', color: 'text-rose-700 bg-rose-50 border-rose-200', label: 'Request Declined' },
            pending: { icon: 'hourglass_empty', color: 'text-amber-600 bg-amber-50 border-amber-200', label: 'Requested' },
            accepted: { icon: 'check_circle', color: 'text-emerald-700 bg-emerald-50 border-emerald-200', label: 'Approved' },
            otp: { icon: 'key', color: 'text-amber-700 bg-amber-50 border-amber-200', label: 'Pickup OTP' },
            successfully_received: { icon: 'menu_book', color: 'text-blue-700 bg-blue-50 border-blue-200', label: 'Received' },
            return_requested: { icon: 'assignment_return', color: 'text-amber-700 bg-amber-50 border-amber-200', label: 'Return Requested' },
            return_confirmed: { icon: 'assignment_turned_in', color: 'text-emerald-700 bg-emerald-50 border-emerald-200', label: 'Returned' },
            penalty: { icon: 'warning', color: 'text-rose-700 bg-rose-50 border-rose-200', label: 'Overdue Penalty' },
            overdue_notice: { icon: 'warning', color: 'text-rose-700 bg-rose-50 border-rose-200', label: 'Overdue Notice' },
            completed: { icon: 'verified', color: 'text-emerald-800 bg-emerald-50 border-emerald-200', label: 'Completed' },
          };

          const testBtnHtml = `
            <div class="p-3 mb-3 bg-gradient-to-r from-amber-500/15 via-brand-rosewood/15 to-amber-500/15 rounded-xl border border-amber-500/30 text-center shadow-sm">
              <div class="text-[11px] font-bold text-brand-rosewood dark:text-white mb-1">📧 Email Notification Simulator</div>
              <p class="text-[10px] text-gray-500 dark:text-gray-300 mb-2">Simulate real student notifications for your active account.</p>
              <button onclick="window.testAllEmailNotifications()" class="w-full py-1.5 px-3 bg-brand-rosewood hover:bg-brand-rosewoodHover text-white text-xs font-bold rounded-full shadow-sm transition-transform active:scale-95 flex items-center justify-center gap-1.5">
                <span class="material-symbols-outlined text-xs">bolt</span>
                Test All 8 Email Notifications
              </button>
            </div>
          `;

          const itemsHtml = json.data.map((n, idx) => {
            const conf = typeIcons[n.type] || { icon: 'mail', color: 'text-gray-700 bg-gray-50 border-gray-200', label: 'Notification' };
            const timeStr = n.createdAt ? new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Recent';
            return `
              <div onclick="window.openEmailPreview(${idx})" class="p-3 rounded-xl bg-white dark:bg-brand-darkCard border border-brand-rosewood/15 hover:border-brand-rosewood/40 shadow-sm cursor-pointer transition-all hover:-translate-y-0.5 space-y-1.5">
                <div class="flex items-center justify-between gap-1">
                  <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${conf.color}">
                    <span class="material-symbols-outlined text-[11px]">${escapeHtml(conf.icon)}</span>
                    ${escapeHtml(conf.label)}
                  </span>
                  <span class="text-[10px] text-gray-400 font-medium">${escapeHtml(timeStr)}</span>
                </div>
                <h4 class="font-bold text-xs text-brand-rosewood dark:text-white line-clamp-1">${escapeHtml(n.title)}</h4>
                <p class="text-[11px] text-gray-600 dark:text-gray-300 line-clamp-2">${escapeHtml(n.preview || n.subject)}</p>
                <div class="flex justify-between items-center pt-1 text-[10px] text-brand-rosewood dark:text-brand-dustyRose font-bold">
                  <span>To: ${escapeHtml(n.userEmail)}</span>
                  <span class="inline-flex items-center gap-0.5 underline">View Full Email &rarr;</span>
                </div>
              </div>
            `;
          }).join('');

          c.innerHTML = testBtnHtml + itemsHtml;
        }
      }
    } catch (err) {
      console.warn('Live notifications fetch notice:', err.message);
    }
  }

  function hookEmailNotifications() {
    const origToggle = window.toggleNotificationDrawer;
    window.toggleNotificationDrawer = function () {
      if (typeof origToggle === 'function') origToggle.apply(this, arguments);
      fetchLiveNotifications();
    };

    setTimeout(fetchLiveNotifications, 1500);
  }

  /* ==========================================================================
     CAMPUS UPI PAYMENT, STUDENT DASHBOARD TRACKING & LIBRARIAN VERIFICATION
     ========================================================================== */

  function getAuthToken() {
    return authToken || localStorage.getItem('booknexus_token') || localStorage.getItem('bookhive_token') || '';
  }

  let liveTransactions = [];
  let liveRentals = [];
  let currentPaymentTxn = null;

  function ensureCampusUpiModal() {
    if (document.getElementById('campusUpiModal')) return;

    const modalHtml = `
    <div id="campusUpiModal" class="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm hidden flex items-center justify-center p-4">
      <div class="bg-brand-ivory dark:bg-brand-darkSurface rounded-3xl max-w-lg w-full p-6 sm:p-7 relative border border-brand-rosewood/20 shadow-2xl space-y-5">
        <button type="button" onclick="window.closeCampusUpiModal()" class="absolute top-5 right-5 text-gray-400 hover:text-brand-rosewood dark:hover:text-white p-1 rounded-full">
          <span class="material-symbols-outlined text-2xl">close</span>
        </button>

        <div class="flex items-center gap-3 border-b border-brand-rosewood/15 pb-4">
          <div class="w-10 h-10 rounded-2xl bg-brand-rosewood/10 text-brand-rosewood dark:text-brand-dustyRose flex items-center justify-center">
            <span class="material-symbols-outlined text-2xl">qr_code_2</span>
          </div>
          <div>
            <h3 class="font-display text-xl font-bold text-brand-rosewood dark:text-white">Campus UPI Payment</h3>
            <p class="text-xs text-gray-500 dark:text-gray-400">Zero-fee campus digital settlement</p>
          </div>
        </div>

        <div class="bg-brand-cream dark:bg-brand-darkCard p-4 rounded-2xl border border-brand-rosewood/15 space-y-2">
          <div class="flex justify-between items-center text-xs">
            <span class="text-gray-500 font-medium">Purpose:</span>
            <span id="upiModalPurpose" class="font-bold text-brand-rosewood dark:text-white">Library Overdue Fine</span>
          </div>
          <div class="flex justify-between items-center text-xs">
            <span class="text-gray-500 font-medium">Resource:</span>
            <span id="upiModalBookTitle" class="font-bold text-brand-rosewood dark:text-white truncate max-w-[200px]">Clean Code</span>
          </div>
          <div class="flex justify-between items-center text-xs">
            <span class="text-gray-500 font-medium">Transaction Ref:</span>
            <span id="upiModalTxnRef" class="font-mono font-bold text-brand-rosewood dark:text-brand-dustyRose">TXN-0000</span>
          </div>
          <div class="flex justify-between items-center pt-2 border-t border-brand-rosewood/10">
            <span class="font-bold text-xs uppercase tracking-wider text-gray-600 dark:text-gray-300">Amount Due:</span>
            <span id="upiModalAmount" class="font-display font-extrabold text-2xl text-brand-rosewood dark:text-brand-dustyRose">₹0.00</span>
          </div>
        </div>

        <div id="upiConfiguredContainer" class="space-y-4">
          <div class="flex flex-col items-center justify-center p-4 bg-white dark:bg-brand-darkCard rounded-2xl border border-brand-rosewood/15 shadow-inner">
            <div id="upiQrCodeWrapper" class="w-48 h-48 bg-gray-50 flex items-center justify-center rounded-xl overflow-hidden border border-gray-200">
              <img id="upiQrCodeImg" src="" alt="Campus UPI QR Code" class="w-full h-full object-contain" />
            </div>
            <p class="text-[11px] text-gray-500 mt-2 font-medium">Scan with GPay, PhonePe, Paytm or any UPI App</p>
          </div>

          <div class="flex items-center justify-between p-3 rounded-xl bg-brand-parchment dark:bg-brand-darkSurface border border-brand-rosewood/15 text-xs">
            <div>
              <span class="text-[10px] uppercase font-bold text-gray-500 block">Campus UPI ID</span>
              <span id="upiModalPayeeVpa" class="font-mono font-bold text-brand-rosewood dark:text-white">Not configured</span>
            </div>
            <button type="button" onclick="window.copyCampusUpiId()" class="px-3 py-1.5 rounded-full bg-brand-rosewood text-white text-[11px] font-bold hover:bg-brand-rosewoodHover transition-colors flex items-center gap-1 shadow-sm">
              <span class="material-symbols-outlined text-sm">content_copy</span> Copy
            </button>
          </div>

          <div class="text-center">
            <a id="upiModalDeepLink" href="#" class="inline-flex items-center gap-1.5 text-xs font-bold text-brand-rosewood dark:text-brand-dustyRose hover:underline">
              <span class="material-symbols-outlined text-sm">open_in_new</span> Pay directly in UPI App (Mobile)
            </a>
          </div>
        </div>

        <div id="upiUnconfiguredContainer" class="hidden p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs space-y-2">
          <div class="flex items-center gap-2 font-bold text-sm">
            <span class="material-symbols-outlined text-amber-600">warning</span>
            Campus UPI ID Not Configured
          </div>
          <p>The campus administration has not configured an active UPI VPA in library settings. Please visit the library circulation desk to settle your dues in cash or via counter POS.</p>
        </div>

        <div class="space-y-3 pt-2 border-t border-brand-rosewood/15">
          <div>
            <label for="campusUpiUtrInput" class="block text-xs font-bold text-brand-rosewood dark:text-white mb-1">
              Enter 12-Digit UPI Reference / UTR Number <span class="text-red-500">*</span>
            </label>
            <input type="text" id="campusUpiUtrInput" placeholder="e.g. 429381029384" maxlength="30" class="w-full bg-white dark:bg-brand-darkCard border border-brand-rosewood/20 rounded-xl p-3 text-xs font-mono font-bold outline-none focus:border-brand-rosewood focus:ring-1 focus:ring-brand-rosewood" />
          </div>

          <div class="p-3 bg-brand-parchment/60 dark:bg-brand-darkSurface rounded-xl border border-brand-rosewood/10 text-[11px] text-gray-600 dark:text-gray-300 leading-relaxed">
            <span class="font-bold text-brand-rosewood dark:text-brand-dustyRose">⚠️ Manual Librarian Verification Required:</span> Submitting this reference marks your payment as <span class="font-bold text-amber-700 bg-amber-100 px-1 py-0.5 rounded">Pending Verification</span>. The campus librarian will manually cross-reference your UTR against the college bank terminal before confirming settlement.
          </div>

          <button id="btnSubmitUpiUtr" type="button" onclick="window.submitCampusUpiUtr()" class="w-full py-3 px-4 bg-brand-rosewood hover:bg-brand-rosewoodHover text-white text-xs font-bold rounded-xl shadow transition-transform active:scale-95 flex items-center justify-center gap-2">
            <span class="material-symbols-outlined text-base">send</span>
            Submit Payment for Verification
          </button>
        </div>
      </div>
    </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
  }

  window.closeCampusUpiModal = function () {
    const modal = document.getElementById('campusUpiModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
  };

  window.copyCampusUpiId = function () {
    const vpa = document.getElementById('upiModalPayeeVpa')?.textContent || '';
    if (vpa && navigator.clipboard) {
      navigator.clipboard.writeText(vpa);
      if (typeof showToast === 'function') showToast('Campus UPI ID copied: ' + vpa, 'success');
    }
  };

  window.openCampusUpiPayModal = async function (opts = {}) {
    ensureCampusUpiModal();
    const token = getAuthToken();
    const modal = document.getElementById('campusUpiModal');

    const {
      rentalId = null,
      bookId = null,
      title = 'Library Materials',
      amount = 50,
      type = 'fine_payment',
      note = ''
    } = opts;

    if (typeof showToast === 'function') showToast('Initiating campus payment session...', 'info');

    try {
      const res = await fetch(`${API_BASE}/payments/initiate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          rentalId,
          bookId,
          type,
          amount: Number(amount),
          note: note || `Payment for ${title}`
        })
      });

      const json = await res.json();
      if (!json || !json.success) {
        if (typeof showToast === 'function') showToast(json.message || 'Could not initiate payment', 'error');
        return;
      }

      currentPaymentTxn = json.data;

      document.getElementById('upiModalPurpose').textContent = (type || 'fine_payment').replace(/_/g, ' ').toUpperCase();
      document.getElementById('upiModalBookTitle').textContent = title;
      document.getElementById('upiModalTxnRef').textContent = currentPaymentTxn.transactionRef;
      document.getElementById('upiModalAmount').textContent = '₹' + Number(currentPaymentTxn.amount).toFixed(2);
      const utrEl = document.getElementById('campusUpiUtrInput');
      if (utrEl) utrEl.value = '';

      const upiContainer = document.getElementById('upiConfiguredContainer');
      const unconfigContainer = document.getElementById('upiUnconfiguredContainer');

      if (json.isUpiConfigured && json.upiUri) {
        if (upiContainer) upiContainer.classList.remove('hidden');
        if (unconfigContainer) unconfigContainer.classList.add('hidden');
        const vpaEl = document.getElementById('upiModalPayeeVpa');
        if (vpaEl) vpaEl.textContent = json.campusUpiId;
        const linkEl = document.getElementById('upiModalDeepLink');
        if (linkEl) linkEl.href = json.upiUri;

        const qrImg = document.getElementById('upiQrCodeImg');
        if (qrImg) {
          qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(json.upiUri)}`;
        }
      } else {
        if (upiContainer) upiContainer.classList.add('hidden');
        if (unconfigContainer) unconfigContainer.classList.remove('hidden');
      }

      if (modal) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
      }
    } catch (err) {
      console.error('Initiate payment error:', err);
      if (typeof showToast === 'function') showToast('Server error: ' + err.message, 'error');
    }
  };

  window.submitCampusUpiUtr = async function () {
    if (!currentPaymentTxn) {
      if (typeof showToast === 'function') showToast('No active transaction found.', 'error');
      return;
    }

    const utrInput = document.getElementById('campusUpiUtrInput');
    const utrVal = (utrInput ? utrInput.value : '').trim();

    if (!utrVal || utrVal.length < 6) {
      if (typeof showToast === 'function') showToast('Please enter a valid 12-digit UPI Reference / UTR Number.', 'warning');
      if (utrInput) utrInput.focus();
      return;
    }

    const token = getAuthToken();
    const btn = document.getElementById('btnSubmitUpiUtr');
    if (btn) btn.disabled = true;

    try {
      const res = await fetch(`${API_BASE}/payments/submit-utr`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          transactionRef: currentPaymentTxn.transactionRef,
          utrNumber: utrVal
        })
      });

      const json = await res.json();
      if (json && json.success) {
        if (typeof showToast === 'function') {
          showToast('✅ Payment submitted! Status: Pending Verification by Librarian.', 'success');
        }
        window.closeCampusUpiModal();
        await fetchLiveTransactions();
        await fetchLiveRentalsAndSync();
      } else {
        if (typeof showToast === 'function') showToast(json.message || 'Submission failed', 'error');
      }
    } catch (err) {
      console.error('Submit UTR error:', err);
      if (typeof showToast === 'function') showToast('Connection error: ' + err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  window.librarianVerifyPayment = async function (transactionRef, amount) {
    if (!confirm(`Verify payment ${transactionRef} for ₹${amount}?\n\nThis confirms the funds have cleared on the campus bank terminal, resets student overdue penalties, and dispatches the official receipt email.`)) {
      return;
    }

    const token = getAuthToken();
    try {
      const res = await fetch(`${API_BASE}/payments/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          transactionRef,
          note: 'Manually verified by Librarian on campus bank terminal'
        })
      });

      const json = await res.json();
      if (json && json.success) {
        if (typeof showToast === 'function') {
          showToast(`✅ Payment ${transactionRef} verified! Receipt emailed to student.`, 'success');
        }
        await fetchLiveTransactions();
        await fetchLiveRentalsAndSync();
      } else {
        if (typeof showToast === 'function') showToast(json.message || 'Verification failed', 'error');
      }
    } catch (err) {
      console.error('Librarian verify error:', err);
      if (typeof showToast === 'function') showToast('Verification error: ' + err.message, 'error');
    }
  };

  window.librarianRejectPayment = async function (transactionRef) {
    const reason = prompt(`Enter reason for rejecting payment ${transactionRef}:`, 'UTR reference could not be located on campus bank statement.');
    if (reason === null) return;

    const token = getAuthToken();
    try {
      const res = await fetch(`${API_BASE}/payments/reject`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          transactionRef,
          reason: reason || 'Invalid or unverified UPI reference.'
        })
      });

      const json = await res.json();
      if (json && json.success) {
        if (typeof showToast === 'function') {
          showToast(`❌ Payment ${transactionRef} rejected. Student notified.`, 'info');
        }
        await fetchLiveTransactions();
      } else {
        if (typeof showToast === 'function') showToast(json.message || 'Rejection failed', 'error');
      }
    } catch (err) {
      console.error('Librarian reject error:', err);
      if (typeof showToast === 'function') showToast('Rejection error: ' + err.message, 'error');
    }
  };

  function getStatusBadge(status, utr) {
    switch (status) {
      case 'initiated':
        return `<span class="inline-flex items-center gap-1 bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200 text-[10px] font-bold px-2 py-0.5 rounded-full border border-blue-300">Initiated</span>`;
      case 'pending':
        return `<span class="inline-flex items-center gap-1 bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200 text-[10px] font-bold px-2 py-0.5 rounded-full border border-amber-300" title="UTR: ${escapeHtml(utr || '')}">⏳ Pending Verification</span>`;
      case 'successful':
        return `<span class="inline-flex items-center gap-1 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200 text-[10px] font-bold px-2 py-0.5 rounded-full border border-emerald-300">✓ Successful</span>`;
      case 'rejected':
        return `<span class="inline-flex items-center gap-1 bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200 text-[10px] font-bold px-2 py-0.5 rounded-full border border-rose-300">✗ Rejected</span>`;
      case 'refunded':
        return `<span class="inline-flex items-center gap-1 bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-200 text-[10px] font-bold px-2 py-0.5 rounded-full border border-purple-300">↺ Refunded</span>`;
      default:
        return `<span class="bg-gray-100 text-gray-700 text-[10px] font-bold px-2 py-0.5 rounded">${escapeHtml(status)}</span>`;
    }
  }

  async function fetchLiveTransactions() {
    const token = getAuthToken();
    if (!token) return;

    try {
      const res = await fetch(`${API_BASE}/payments`, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      const json = await res.json();
      if (json && json.success && Array.isArray(json.data)) {
        liveTransactions = json.data;

        window.transactionsList = liveTransactions.map(t => ({
          id: t.transactionRef,
          title: (t.book && t.book.title) ? t.book.title : (t.type ? t.type.replace(/_/g, ' ') : 'Library Material'),
          type: t.type ? t.type.replace(/_/g, ' ').toUpperCase() : 'PAYMENT',
          date: new Date(t.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
          amount: '₹' + Number(t.amount).toFixed(2),
          status: t.status === 'initiated' ? 'Initiated' :
            t.status === 'pending' ? 'Pending Verification' :
              t.status === 'successful' ? 'Successful' :
                t.status === 'rejected' ? 'Rejected' :
                  t.status === 'refunded' ? 'Refunded' : 'Completed',
          raw: t
        }));

        renderLiveStudentTransactions();
        renderLiveAdminLedger();
        renderLibrarianVerificationDesk();
      }
    } catch (err) {
      console.warn('Fetch live transactions notice:', err.message);
    }
  }

  function renderLiveStudentTransactions() {
    const tbody = document.getElementById('studentTransactionsTableBody');
    if (!tbody) return;

    if (!liveTransactions || !liveTransactions.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="py-10 text-center text-xs font-semibold text-gray-500">
            <span class="material-symbols-outlined text-3xl text-gray-400 block mb-1">receipt_long</span>
            No payment or transaction records found.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = liveTransactions.map(t => {
      const bTitle = t.book?.title || t.type?.replace(/_/g, ' ') || 'Library Material';
      const dateStr = new Date(t.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      const safeRef = escapeHtml(t.transactionRef);
      return `
        <tr class="hover:bg-brand-parchment/50">
          <td class="py-3 px-4 font-mono font-bold">${safeRef}</td>
          <td class="py-3 px-4 font-bold">${escapeHtml(bTitle)}</td>
          <td class="py-3 px-4"><span class="bg-brand-rosewood/10 text-brand-rosewood text-[10px] font-bold px-2 py-0.5 rounded uppercase">${escapeHtml(t.type?.replace(/_/g, ' '))}</span></td>
          <td class="py-3 px-4">${escapeHtml(dateStr)}</td>
          <td class="py-3 px-4 font-bold text-brand-rosewood">₹${Number(t.amount).toFixed(2)}</td>
          <td class="py-3 px-4">${getStatusBadge(t.status, t.gatewayReference)}</td>
          <td class="py-3 px-4 text-right">
            <button onclick="previewReceipt('${safeRef}')" class="text-xs font-bold text-brand-rosewood hover:underline">View Receipt</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderLiveAdminLedger() {
    const tbody = document.getElementById('adminLedgerTableBody');
    if (!tbody) return;

    if (!liveTransactions || !liveTransactions.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="py-10 text-center text-xs font-semibold text-gray-500">
            <span class="material-symbols-outlined text-3xl text-gray-400 block mb-1">account_balance_wallet</span>
            No campus transactions recorded yet.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = liveTransactions.map(t => {
      const bTitle = t.book?.title || t.type?.replace(/_/g, ' ') || 'Library Material';
      const dateStr = new Date(t.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      const isPending = t.status === 'pending';
      const safeRef = escapeHtml(t.transactionRef);
      return `
        <tr class="hover:bg-brand-parchment/50">
          <td class="py-3 px-4 font-mono font-bold">${safeRef}</td>
          <td class="py-3 px-4 font-bold">${escapeHtml(bTitle)}<br><span class="text-[10px] text-gray-500 font-normal">Student: ${escapeHtml(t.user?.name || 'Student')} (${escapeHtml(t.user?.usn || '')})</span></td>
          <td class="py-3 px-4"><span class="bg-brand-rosewood/10 text-brand-rosewood text-[10px] font-bold px-2 py-0.5 rounded uppercase">${escapeHtml(t.type?.replace(/_/g, ' '))}</span></td>
          <td class="py-3 px-4">${escapeHtml(dateStr)}</td>
          <td class="py-3 px-4 font-bold text-brand-rosewood">₹${Number(t.amount).toFixed(2)}</td>
          <td class="py-3 px-4">
            ${getStatusBadge(t.status, t.gatewayReference)}
            ${t.gatewayReference ? `<div class="text-[10px] font-mono text-gray-500 mt-0.5">UTR: ${escapeHtml(t.gatewayReference)}</div>` : ''}
          </td>
          <td class="py-3 px-4 text-right space-x-1">
            ${isPending ? `
              <button onclick="window.librarianVerifyPayment('${safeRef}', ${Number(t.amount)})" class="px-2 py-1 bg-emerald-700 text-white rounded text-[11px] font-bold hover:bg-emerald-800">Verify</button>
              <button onclick="window.librarianRejectPayment('${safeRef}')" class="px-2 py-1 bg-rose-700 text-white rounded text-[11px] font-bold hover:bg-rose-800">Reject</button>
            ` : `
              <button onclick="previewReceipt('${safeRef}')" class="text-xs font-bold text-brand-rosewood hover:underline">Receipt</button>
            `}
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderLibrarianVerificationDesk() {
    const host = document.getElementById('adminPanelLedger');
    if (!host) return;

    let deskEl = document.getElementById('campusUpiAdminDeskHost');
    if (!deskEl) {
      deskEl = document.createElement('div');
      deskEl.id = 'campusUpiAdminDeskHost';
      deskEl.className = 'my-4 space-y-4';
      host.insertBefore(deskEl, host.firstChild);
    }

    const pendingTxns = liveTransactions.filter(t => t.status === 'pending');

    deskEl.innerHTML = `
      <div class="p-5 bg-gradient-to-r from-amber-500/10 via-brand-rosewood/10 to-amber-500/10 rounded-2xl border border-amber-500/30 space-y-4 shadow-sm">
        <div class="flex flex-wrap justify-between items-center gap-2">
          <div class="flex items-center gap-2.5">
            <div class="w-9 h-9 rounded-xl bg-brand-rosewood text-white flex items-center justify-center shadow-sm">
              <span class="material-symbols-outlined text-xl">verified_user</span>
            </div>
            <div>
              <h4 class="font-bold text-sm text-brand-rosewood dark:text-white">Campus UPI Payment Verification Desk</h4>
              <p class="text-xs text-gray-500 dark:text-gray-400">Authorized manual verification of student UPI UTR references. Confirm against campus bank statement before clearing dues.</p>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-1 rounded-full text-xs font-bold ${pendingTxns.length > 0 ? 'bg-amber-100 text-amber-800 border border-amber-300 animate-pulse' : 'bg-emerald-100 text-emerald-800'}">
              ${pendingTxns.length} Pending Verification
            </span>
            <button type="button" onclick="window.fetchLiveTransactions()" class="px-3 py-1 bg-white dark:bg-brand-darkCard border border-brand-rosewood/20 rounded-xl text-xs font-bold text-brand-rosewood hover:bg-brand-rosewood/10 flex items-center gap-1">
              <span class="material-symbols-outlined text-sm">refresh</span> Refresh
            </button>
          </div>
        </div>

        ${pendingTxns.length === 0 ? `
          <div class="p-4 rounded-xl bg-white/70 dark:bg-brand-darkCard/70 border border-brand-rosewood/10 text-center text-xs text-gray-500 font-medium">
            ✅ All student UPI payments are up to date. No pending UTR submissions awaiting verification.
          </div>
        ` : `
          <div class="overflow-x-auto rounded-xl border border-brand-rosewood/15 bg-white dark:bg-brand-darkCard">
            <table class="w-full text-xs text-left">
              <thead class="bg-brand-parchment dark:bg-brand-darkSurface uppercase text-[10px] text-gray-600 dark:text-gray-300">
                <tr>
                  <th class="py-2.5 px-3">Date</th>
                  <th class="py-2.5 px-3">Student</th>
                  <th class="py-2.5 px-3">Resource / Purpose</th>
                  <th class="py-2.5 px-3">Amount</th>
                  <th class="py-2.5 px-3">Txn Ref</th>
                  <th class="py-2.5 px-3">Submitted UTR</th>
                  <th class="py-2.5 px-3 text-right">Librarian Action</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-brand-rosewood/10">
                ${pendingTxns.map(t => {
                  const safeRef = escapeHtml(t.transactionRef);
                  return `
                  <tr class="hover:bg-brand-parchment/50">
                    <td class="py-2.5 px-3 text-gray-500">${escapeHtml(new Date(t.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }))}</td>
                    <td class="py-2.5 px-3 font-bold">${escapeHtml(t.user?.name || 'Student')}<br><span class="text-[10px] font-mono text-gray-500">${escapeHtml(t.user?.usn || '')}</span></td>
                    <td class="py-2.5 px-3">${escapeHtml(t.book?.title || t.type?.replace(/_/g, ' ') || 'Library Material')}</td>
                    <td class="py-2.5 px-3 font-bold text-brand-rosewood">₹${Number(t.amount).toFixed(2)}</td>
                    <td class="py-2.5 px-3 font-mono text-[11px] font-bold text-gray-600">${safeRef}</td>
                    <td class="py-2.5 px-3 font-mono font-bold text-amber-700 bg-amber-50/50">${escapeHtml(t.gatewayReference || 'Awaiting UTR')}</td>
                    <td class="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
                      <button type="button" onclick="window.librarianVerifyPayment('${safeRef}', ${Number(t.amount)})" class="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg font-bold text-[11px] shadow-sm transition-transform active:scale-95 inline-flex items-center gap-1">
                        <span class="material-symbols-outlined text-xs">check</span> Verify & Settle
                      </button>
                      <button type="button" onclick="window.librarianRejectPayment('${safeRef}')" class="px-2.5 py-1 bg-rose-700 hover:bg-rose-800 text-white rounded-lg font-bold text-[11px] shadow-sm transition-transform active:scale-95 inline-flex items-center gap-1">
                        <span class="material-symbols-outlined text-xs">close</span> Reject
                      </button>
                    </td>
                  </tr>
                `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;
  }

  // Keeps the rental list other panels read from, then defers every dashboard
  // number to the one authoritative /analytics/user-dashboard response.
  async function fetchLiveRentalsAndSync() {
    const token = getAuthToken();
    if (!token) return;

    try {
      const res = await fetch(`${API_BASE}/rentals`, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      const json = await res.json();
      if (json && json.success && Array.isArray(json.data)) {
        liveRentals = json.data;
      }
    } catch (err) {
      console.warn('Live rentals fetch notice:', err.message);
    }

    await bnLoadDashboard(true);
  }

  function renderStudentDashboardTracker(stats = {}) {
    const host = document.getElementById('dashboardHost');
    if (!host) return;

    const trackerId = 'campusLifecycleTrackerHost';
    let trackerEl = document.getElementById(trackerId);
    if (!trackerEl) {
      trackerEl = document.createElement('div');
      trackerEl.id = trackerId;
      trackerEl.className = 'my-6';
    }
    // Mounted as a sibling of #dashboardHost: the dashboard rewrites its own
    // innerHTML on every filter change, which used to delete this panel.
    const mount = host.parentNode || host;
    if (trackerEl.parentNode !== mount) mount.insertBefore(trackerEl, host);

    trackerEl.innerHTML = `
      <div class="p-6 bg-gradient-to-br from-brand-parchment via-brand-cream to-brand-parchment dark:from-brand-darkSurface dark:to-brand-darkCard rounded-3xl border border-brand-rosewood/20 shadow-md space-y-5">
        <div class="flex flex-wrap justify-between items-center gap-2 border-b border-brand-rosewood/15 pb-4">
          <div>
            <span class="text-[10px] uppercase font-extrabold tracking-widest text-brand-dustyRose">Academic &amp; Rental Operations</span>
            <h3 class="font-display text-xl font-bold text-brand-rosewood dark:text-white">Student Dashboard &amp; Payment Tracker</h3>
          </div>
          <div class="flex items-center gap-2">
            <span class="inline-flex items-center gap-1 text-[11px] font-bold px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-300">
              <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              MongoDB Synced
            </span>
            <button type="button" onclick="window.fetchLiveRentalsAndSync();window.fetchLiveTransactions();" class="p-1.5 rounded-xl bg-white dark:bg-brand-darkSurface border border-brand-rosewood/15 text-brand-rosewood dark:text-white hover:bg-brand-rosewood/10" title="Refresh Live Data">
              <span class="material-symbols-outlined text-base">refresh</span>
            </button>
          </div>
        </div>

        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          <div class="p-3.5 rounded-2xl bg-white dark:bg-brand-darkCard border border-brand-rosewood/10 shadow-sm space-y-1">
            <div class="text-[10px] font-extrabold uppercase text-gray-500">1. Borrow Requests</div>
            <div class="text-xl font-extrabold text-brand-rosewood dark:text-white">${stats.borrowTotal || 0}</div>
            <div class="text-[10px] space-y-0.5 text-gray-600 dark:text-gray-300">
              <div class="flex justify-between"><span>Pending:</span> <b class="text-amber-600">${stats.borrowPending || 0}</b></div>
              <div class="flex justify-between"><span>Approved:</span> <b class="text-emerald-600">${stats.borrowApproved || 0}</b></div>
              <div class="flex justify-between"><span>Rejected:</span> <b class="text-rose-600">${stats.borrowRejected || 0}</b></div>
            </div>
          </div>

          <div class="p-3.5 rounded-2xl bg-white dark:bg-brand-darkCard border border-brand-rosewood/10 shadow-sm space-y-1">
            <div class="text-[10px] font-extrabold uppercase text-gray-500">2. Active Rentals</div>
            <div class="text-xl font-extrabold text-brand-rosewood dark:text-white">${stats.activeRentalsCount || 0}</div>
            <div class="text-[10px] text-gray-600 dark:text-gray-300 line-clamp-2">
              ${stats.latestActiveBook ? `<b>${escapeHtml(stats.latestActiveBook)}</b><br><span class="text-gray-400">Due: ${escapeHtml(stats.latestDueDate || 'In Loan')}</span>` : 'No active books'}
            </div>
          </div>

          <div class="p-3.5 rounded-2xl bg-white dark:bg-brand-darkCard border border-brand-rosewood/10 shadow-sm space-y-1">
            <div class="text-[10px] font-extrabold uppercase text-gray-500">3. Returns</div>
            <div class="text-xl font-extrabold text-brand-rosewood dark:text-white">${stats.returnsTotal || 0}</div>
            <div class="text-[10px] space-y-0.5 text-gray-600 dark:text-gray-300">
              <div class="flex justify-between"><span>Requested:</span> <b>${stats.returnsRequested || 0}</b></div>
              <div class="flex justify-between"><span>Approved:</span> <b>${stats.returnsApproved || 0}</b></div>
              <div class="flex justify-between"><span>Completed:</span> <b class="text-emerald-600">${stats.returnsCompleted || 0}</b></div>
            </div>
          </div>

          <div class="p-3.5 rounded-2xl bg-white dark:bg-brand-darkCard border ${stats.totalPenaltyAmount > 0 ? 'border-rose-400 bg-rose-50/30' : 'border-brand-rosewood/10'} shadow-sm space-y-1">
            <div class="text-[10px] font-extrabold uppercase text-gray-500">4. Overdue Penalties</div>
            <div class="text-xl font-extrabold ${stats.totalPenaltyAmount > 0 ? 'text-rose-600' : 'text-brand-rosewood dark:text-white'}">₹${stats.totalPenaltyAmount || 0}</div>
            <div class="text-[10px] text-gray-600 dark:text-gray-300">
              <div>Days Overdue: <b>${stats.overdueDays || 0}d</b></div>
              <div class="mt-1">
                ${stats.totalPenaltyAmount > 0 ? `
                  <button type="button" data-fine-title="${escapeHtml(stats.overdueBookTitle || 'Library Overdue Book')}" data-fine-amount="${Number(stats.totalPenaltyAmount)}" onclick="window.openCampusUpiPayModal({ title: this.dataset.fineTitle, amount: Number(this.dataset.fineAmount), type: 'fine_payment' })" class="w-full py-1 px-2 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-bold text-[10px] shadow-sm flex items-center justify-center gap-1">
                    <span class="material-symbols-outlined text-xs">payments</span> Pay Fine
                  </button>
                ` : '<span class="text-emerald-600 font-bold">No Fines Due</span>'}
              </div>
            </div>
          </div>

          <div class="p-3.5 rounded-2xl bg-white dark:bg-brand-darkCard border border-brand-rosewood/10 shadow-sm space-y-1">
            <div class="text-[10px] font-extrabold uppercase text-gray-500">5. Payment States</div>
            <div class="text-xl font-extrabold text-brand-rosewood dark:text-white">${stats.paymentsTotal || 0}</div>
            <div class="text-[10px] space-y-0.5 text-gray-600 dark:text-gray-300">
              <div class="flex justify-between"><span>Initiated:</span> <b>${stats.payInitiated || 0}</b></div>
              <div class="flex justify-between"><span>Pending:</span> <b class="text-amber-600">${stats.payPending || 0}</b></div>
              <div class="flex justify-between"><span>Verified:</span> <b class="text-emerald-600">${stats.paySuccessful || 0}</b></div>
            </div>
          </div>

          <div class="p-3.5 rounded-2xl bg-white dark:bg-brand-darkCard border border-brand-rosewood/10 shadow-sm space-y-1 flex flex-col justify-between">
            <div>
              <div class="text-[10px] font-extrabold uppercase text-gray-500">6. Ledger</div>
              <div class="text-xl font-extrabold text-brand-rosewood dark:text-white">${stats.ledgerTotal || 0}</div>
              <p class="text-[10px] text-gray-500">Verified receipts &amp; statement history</p>
            </div>
            <button type="button" onclick="if(typeof switchNav==='function')switchNav('transactions');" class="w-full py-1 px-2 rounded-lg bg-brand-rosewood text-white text-[10px] font-bold hover:bg-brand-rosewoodHover flex items-center justify-center gap-1">
              <span class="material-symbols-outlined text-xs">receipt_long</span> View Ledger
            </button>
          </div>
        </div>
        ${(stats.hasActivity === false) ? `
          <div class="p-4 rounded-2xl bg-white/80 dark:bg-brand-darkCard border border-brand-rosewood/15 text-center mt-3">
            <span class="material-symbols-outlined text-2xl text-brand-sage block mb-1">auto_stories</span>
            <p class="text-xs font-bold text-brand-rosewood dark:text-white">You haven't borrowed or rented any books yet. Explore the catalog to get started.</p>
            <button type="button" onclick="if(typeof switchNav==='function')switchNav('browse');" class="mt-2.5 px-4 py-1.5 rounded-full bg-brand-rosewood text-white text-[11px] font-bold shadow-sm hover:bg-brand-rosewoodHover inline-flex items-center gap-1">
              <span class="material-symbols-outlined text-sm">explore</span> Explore Catalog
            </button>
          </div>
        ` : ''}
      </div>
    `;
  }

  function hookPayFineButtons() {
    const origRenderLibTabs = window.renderStudentLibraryTabs;
    if (typeof origLibTabsHooked === 'undefined') {
      window.origLibTabsHooked = true;
      if (typeof origRenderLibTabs === 'function') {
        window.renderStudentLibraryTabs = function () {
          origRenderLibTabs.apply(this, arguments);
          injectPayFineButtonsIntoTables();
        };
      }
    }

    const origRenderRentals = window.renderMyRentals;
    if (typeof origRentalsHooked === 'undefined') {
      window.origRentalsHooked = true;
      if (typeof origRenderRentals === 'function') {
        window.renderMyRentals = function () {
          origRenderRentals.apply(this, arguments);
          injectPayFineButtonsIntoTables();
        };
      }
    }
  }

  function injectPayFineButtonsIntoTables() {
    // 1. Check Library Borrowed Books Table for unpaid late fines
    const libTable = document.querySelector('#viewStudentLibrary table tbody');
    if (libTable) {
      libTable.querySelectorAll('tr').forEach(tr => {
        const text = tr.innerText || '';
        if (text.includes('₹') && (text.includes('Late') || text.includes('Overdue') || text.includes('Fine Pending') || text.includes('Fine Unpaid'))) {
          if (!tr.querySelector('.pay-fine-injected-btn')) {
            const bTitle = tr.querySelector('td:first-child')?.innerText?.trim() || 'Overdue Library Book';
            const fineMatch = text.match(/₹\s*(\d+)/);
            const fineAmt = fineMatch ? parseInt(fineMatch[1], 10) : 50;

            const fineCell = tr.querySelector('td:last-child');
            if (fineCell && fineAmt > 0) {
              const payBtn = document.createElement('div');
              payBtn.className = 'mt-1 pay-fine-injected-btn';
              payBtn.innerHTML = `
                <button type="button" onclick="window.openCampusUpiPayModal({ title: '${bTitle.replace(/'/g, "\\'")}', amount: ${fineAmt}, type: 'fine_payment' })" class="px-2 py-1 bg-brand-rosewood hover:bg-brand-rosewoodHover text-white rounded text-[10px] font-bold flex items-center gap-1 shadow-sm">
                  <span class="material-symbols-outlined text-xs">payments</span> Pay Fine (UPI)
                </button>
              `;
              fineCell.appendChild(payBtn);
            }
          }
        }
      });
    }
  }

  const origPreviewReceipt = window.previewReceipt;
  window.previewReceipt = function (txnId) {
    const t = (window.transactionsList || []).find(x => x.id === txnId);
    if (t && t.raw) {
      const raw = t.raw;
      const recId = document.getElementById('recTxnId');
      const recName = document.getElementById('recStudentName');
      const recRoll = document.getElementById('recStudentRoll');
      const recType = document.getElementById('recTxnType');
      const recTitle = document.getElementById('recBookTitle');
      const recDate = document.getElementById('recTxnDate');
      const recAmt = document.getElementById('recAmount');

      if (recId) recId.innerText = raw.transactionRef;
      if (recName) recName.innerText = raw.user?.name || (window.currentUser && window.currentUser.name) || 'Student';
      if (recRoll) recRoll.innerText = raw.user?.usn || (window.currentUser && window.currentUser.rollNo) || 'CS2026';
      if (recType) recType.innerText = raw.type ? raw.type.replace(/_/g, ' ').toUpperCase() : 'PAYMENT';
      if (recTitle) recTitle.innerText = raw.book?.title || raw.type?.replace(/_/g, ' ') || 'Library Materials';
      if (recDate) recDate.innerText = new Date(raw.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      if (recAmt) recAmt.innerText = '₹' + Number(raw.amount).toFixed(2);

      if (typeof openModal === 'function') openModal('receiptPreviewModal');
      return;
    }
    if (typeof origPreviewReceipt === 'function') origPreviewReceipt.call(this, txnId);
  };

  window.fetchLiveTransactions = fetchLiveTransactions;
  window.fetchLiveRentalsAndSync = fetchLiveRentalsAndSync;


  /* ==========================================================================
     STUDENT DASHBOARD DATA
     Every figure on the dashboard comes from the signed-in student's own
     MongoDB records, fetched once from GET /api/analytics/user-dashboard and
     handed to the dashboard renderer. Nothing is derived from sample data, and
     no number is painted until the request has actually resolved.
     ========================================================================== */

  const DASH_DAY = 86400000;
  let dashboardRequest = null;
  let dashboardData = null;

  const dAgo = v => (v ? (Date.now() - new Date(v).getTime()) / DASH_DAY : null);
  const dAhead = v => (v ? (new Date(v).getTime() - Date.now()) / DASH_DAY : null);
  const d1 = n => Math.round(n * 10) / 10;

  function borrowStage(rec) {
    switch (rec.group) {
      case 'pending': return ['Requested', 'Awaiting owner approval'];
      case 'cancelled': return ['Cancelled', 'Request declined'];
      case 'approved': return rec.pickedUp
        ? ['Return Due', 'Book is with you']
        : ['Ready for Pickup', 'Collect within the pickup window'];
      case 'active': return ['Return Due', 'Book is with you'];
      case 'returned': return ['Returned', rec.depositState === 'pend' ? 'Returned · deposit release pending' : 'Returned'];
      case 'completed': return ['Completed', 'Returned'];
      default: return ['In progress', ''];
    }
  }

  function lendStage(rec) {
    switch (rec.group) {
      case 'pending': return ['Request Received', '—', '—'];
      case 'cancelled': return ['Cancelled', 'Declined', '—'];
      case 'approved': return rec.pickedUp
        ? ['Dropped Off', 'Dropped off', 'Awaiting borrower pickup']
        : ['Awaiting Drop-off', 'You must drop off the book', 'Not yet rented'];
      case 'active': return ['Rented', 'Dropped off', 'With the borrower'];
      case 'returned': return ['Return Pending', 'Dropped off', 'Return verification pending'];
      case 'completed': return ['Completed', 'Dropped off', 'Returned'];
      default: return ['In progress', '—', '—'];
    }
  }

  function toDashRental(rec) {
    const out = {
      id: rec.id, role: rec.role, t: rec.title, a: rec.author, d: rec.dept, w: rec.counterparty,
      rent: rec.rentalFee || 0, dep: rec.depositAmount || 0, g: rec.group,
      s: Math.max(0, d1(dAgo(rec.requestDate) || 0)),
      ds: rec.depositState || 'none',
      pay: rec.paid ? 1 : 0
    };
    if (rec.returnDate) out.e = Math.max(0, d1(dAgo(rec.returnDate)));
    if (rec.depositRetained) { out.ret = rec.depositRetained; out.why = 'Late return · fine kept from the deposit'; }
    if (rec.finePaid) out.fine = rec.finePaid;
    if (rec.fineOutstanding) out.out = rec.fineOutstanding;

    if (rec.role === 'B') {
      const st = borrowStage(rec);
      out.stage = st[0]; out.rt = st[1];
      if (rec.pickedUp) out.pick = 1;
      if (rec.dueDate && !rec.returnDate) {
        out.due = d1(dAhead(rec.dueDate));
        out.rt = out.due >= 0
          ? 'Return due in ' + Math.max(0, Math.round(out.due)) + ' day(s)'
          : 'Overdue by ' + Math.round(-out.due) + ' day(s)';
      }
      if (out.stage === 'Ready for Pickup') out.win = Math.max(0.1, d1(3 - (dAgo(rec.approvedDate) || 0)));
    } else {
      const st = lendStage(rec);
      out.stage = st[0]; out.dr = st[1]; out.rt = st[2];
      out.earn = rec.earned ? 1 : 0;
      if (out.stage === 'Awaiting Drop-off') out.dl = Math.max(0.1, d1(2 - (dAgo(rec.approvedDate || rec.requestDate) || 0)));
      if (out.stage === 'Dropped Off') out.win = Math.max(0.1, d1(3 - (dAgo(rec.approvedDate) || 0)));
      if (rec.dueDate && !rec.returnDate) out.due = d1(dAhead(rec.dueDate));
    }
    return out;
  }

  function toDashLibrary(rec) {
    const out = {
      id: rec.id, t: rec.title, a: rec.author, d: rec.dept,
      s: Math.max(0, d1(dAgo(rec.borrowedDate) || 0))
    };
    if (rec.dueDate) out.due = d1(dAgo(rec.dueDate));
    if (rec.returnDate) out.e = Math.max(0, d1(dAgo(rec.returnDate)));
    if (rec.finePaid) out.fine = rec.finePaid;
    if (rec.fineOutstanding) out.out = rec.fineOutstanding;
    return out;
  }

  function buildTrackerStats(data) {
    const s = data.summary || {};
    const borrowed = (data.rentals && data.rentals.borrowed) || [];
    const lent = (data.rentals && data.rentals.lent) || [];
    const txns = data.transactions || [];
    const has = st => r => st.includes(r.status);

    const activeList = borrowed.filter(has(['active', 'received', 'approved', 'overdue']));
    const latest = activeList[0];
    const overdue = borrowed.filter(r => r.status === 'overdue' || (r.dueDate && !r.returnDate && new Date(r.dueDate) < new Date()));
    const overdueDays = overdue.reduce((max, r) => {
      if (!r.dueDate) return max;
      const d = Math.floor((Date.now() - new Date(r.dueDate).getTime()) / DASH_DAY);
      return d > max ? d : max;
    }, 0);

    return {
      borrowTotal: borrowed.length,
      borrowPending: borrowed.filter(has(['requested', 'pending'])).length,
      borrowApproved: borrowed.filter(has(['approved', 'active', 'received', 'overdue', 'returned', 'completed'])).length,
      borrowRejected: borrowed.filter(has(['rejected'])).length,
      activeRentalsCount: activeList.length,
      latestActiveBook: (latest && latest.book && latest.book.title) || '',
      latestDueDate: latest && latest.dueDate ? new Date(latest.dueDate).toLocaleDateString('en-IN') : '',
      returnsTotal: borrowed.filter(has(['returned', 'completed'])).length + lent.filter(has(['returned', 'completed'])).length,
      returnsRequested: borrowed.filter(has(['returned'])).length,
      returnsApproved: lent.filter(has(['returned'])).length,
      returnsCompleted: borrowed.filter(has(['completed'])).length + lent.filter(has(['completed'])).length,
      overdueDays: Math.max(0, overdueDays),
      totalPenaltyAmount: s.outstandingFines || 0,
      overdueBookTitle: (overdue[0] && overdue[0].book && overdue[0].book.title) || 'Library Book',
      paymentsTotal: txns.length,
      payInitiated: txns.filter(t => t.status === 'initiated').length,
      payPending: txns.filter(t => t.status === 'pending').length,
      paySuccessful: txns.filter(t => t.status === 'successful').length,
      ledgerTotal: txns.length,
      hasActivity: data.hasActivity === true
    };
  }

  function clearDashboardUi() {
    dashboardData = null;
    window.bnDashboardData = null;
    window.bnSessionUser = null;
    const el = document.getElementById('campusLifecycleTrackerHost');
    if (el && el.parentNode) el.parentNode.removeChild(el);
    if (window.NDX && typeof window.NDX.setState === 'function') window.NDX.setState('signedout');
  }

  async function bnLoadDashboard(force) {
    const token = getAuthToken();
    if (!token) { clearDashboardUi(); return null; }
    if (dashboardRequest && !force) return dashboardRequest;

    if (window.NDX && typeof window.NDX.setState === 'function' && (force || !dashboardData)) {
      window.NDX.setState('loading');
    }

    dashboardRequest = (async () => {
      try {
        const res = await fetch(`${API_BASE}/analytics/user-dashboard`, {
          headers: { 'Authorization': 'Bearer ' + token }
        });
        if (res.status === 401) throw new Error('Your session has expired. Please sign in again.');
        let json = null;
        try { json = await res.json(); } catch (e) { json = null; }
        if (!res.ok || !json || !json.success || !json.data) {
          throw new Error((json && json.message) || ('The dashboard service replied with HTTP ' + res.status + '.'));
        }

        const data = json.data;
        dashboardData = data;
        window.bnDashboardData = data;

        const recs = data.records || { rentals: [], library: [] };
        if (window.NDX && typeof window.NDX.setData === 'function') {
          window.NDX.setData((recs.rentals || []).map(toDashRental), (recs.library || []).map(toDashLibrary));
        }
        renderStudentDashboardTracker(buildTrackerStats(data));
        return data;
      } catch (err) {
        console.warn('Dashboard load failed:', err.message);
        if (window.NDX && typeof window.NDX.setState === 'function') window.NDX.setState('error', err.message);
        return null;
      } finally {
        dashboardRequest = null;
      }
    })();

    return dashboardRequest;
  }

  window.bnLoadDashboard = bnLoadDashboard;
  window.bnClearDashboard = clearDashboardUi;

  function hookDashboardNav() {
    const orig = window.switchNav;
    if (typeof orig !== 'function' || window.__bnDashNavHooked) return;
    window.__bnDashNavHooked = true;
    window.switchNav = function (key) {
      const out = orig.apply(this, arguments);
      if (key === 'dashboard') bnLoadDashboard(true);
      return out;
    };
  }

  function initCampusPaymentSystem() {
    ensureCampusUpiModal();
    hookPayFineButtons();
    hookDashboardNav();
    setTimeout(async () => {
      await fetchLiveTransactions();
      await fetchLiveRentalsAndSync();
    }, 600);
  }

  function bindOnboardingDraftInputs() {
    ['nxlNick', 'nxlBio', 'nxlName', 'nxlUsn', 'nxlDob'].forEach(id => {
      const el = document.getElementById(id);
      if (!el || el.dataset.obDraftBound) return;
      el.dataset.obDraftBound = '1';
      el.addEventListener('input', () => {
        if (!getOnboardingToken()) return;
        const fieldMap = {
          nxlNick: 'preferredName',
          nxlBio: 'bio',
          nxlName: 'name',
          nxlUsn: 'usn',
          nxlDob: 'dob',
        };
        saveOnboardingDraft({ [fieldMap[id]]: el.value });
      });
    });
  }

  async function resumeOnboardingIfPending() {
    bindOnboardingDraftInputs();
    const obTok = getOnboardingToken();
    if (!obTok) return;
    if (localStorage.getItem('booknexus_token')) {
      clearOnboardingState();
      return;
    }

    const showExpiredNotice = (msg) => {
      clearOnboardingState();
      window.__openingCreateAccount = true;
      setTimeout(() => { window.__openingCreateAccount = false; }, 150);
      if (typeof openModal === 'function') openModal('authModal');
      if (typeof window.nxaView === 'function') window.nxaView('ch');
      const banner = document.getElementById('nxaBanner');
      if (banner) {
        banner.className = 'nxa-banner bad';
        banner.textContent = msg;
        banner.hidden = false;
        banner.style.display = 'block';
      }
      if (typeof showToast === 'function') showToast(msg, 'error');
    };

    const payload = decodeJwtPayloadClient(obTok);
    if (payload && payload.exp && Date.now() >= payload.exp * 1000) {
      showExpiredNotice('Your 30-minute sign-up session expired. Please start again.');
      return;
    }

    const draft = getOnboardingDraft() || {};
    if (draft.quizAnswers) window.__googleQuizAnswers = draft.quizAnswers;
    if (draft.obQuizAnswers) window.__obQuizAnswers = draft.obQuizAnswers;
    if (draft.suQuizAnswers) window.__suQuizAnswers = draft.suQuizAnswers;

    if (payload && payload.purpose === 'google_onboarding') {
      if (typeof openGoogleStudentOnboarding === 'function') {
        openGoogleStudentOnboarding({
          email: draft.email || payload.email || '',
          name: draft.name || payload.name || '',
          googleId: draft.googleId || payload.googleId || '',
          usn: draft.usn || '',
          dob: draft.dob || '',
          token: obTok
        });
        if (draft.step === 2 && typeof window.nxlStep === 'function') {
          window.nxlStep(2);
          if (document.getElementById('nxlNick') && draft.preferredName !== undefined) {
            document.getElementById('nxlNick').value = draft.preferredName;
          }
          if (document.getElementById('nxlBio') && draft.bio !== undefined) {
            document.getElementById('nxlBio').value = draft.bio;
          }
        }
      }
      return;
    }

    try {
      const res = await fetch(`${API_BASE}/auth/onboarding/status`, {
        headers: { 'Authorization': 'Bearer ' + obTok }
      });
      if (res.status === 401) {
        showExpiredNotice('Your 30-minute sign-up session expired. Please start again.');
        return;
      }
      if (res.status === 403) {
        clearOnboardingState();
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !json.data) return;

      const d = json.data;
      window.__emailRegistrationData = {
        email: d.email || draft.email || '',
        name: d.name || draft.name || '',
        usn: d.usn || draft.usn || '',
        dob: d.dob || draft.dob || '',
        token: obTok
      };
      window.__currentAuthEmail = window.__emailRegistrationData.email;
      window.__openingCreateAccount = true;
      setTimeout(() => { window.__openingCreateAccount = false; }, 150);
      if (typeof openModal === 'function') openModal('authModal');
      const nxa = document.getElementById('nxa');
      if (nxa) nxa.classList.add('nx-roles');
      const nxaUser = document.getElementById('nxaUser');
      if (nxaUser) { nxaUser.hidden = false; nxaUser.style.display = 'block'; }
      const nxaStaff = document.getElementById('nxaStaff');
      if (nxaStaff) nxaStaff.hidden = true;
      const nxaRp = document.getElementById('nxaRp');
      if (nxaRp) nxaRp.hidden = true;
      ['nxaVCh', 'nxaVPw', 'nxaVPh', 'nxaVIn', 'nxaVUp', 'nxaVFp'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.hidden = true;
      });
      const nForm = document.getElementById('nxaVNew');
      if (nForm) { nForm.hidden = false; nForm.style.display = 'block'; }
      const emChip = document.getElementById('nxlNwEm');
      if (emChip) emChip.textContent = window.__emailRegistrationData.email;
      if (typeof window.nxlStep === 'function') window.nxlStep(2);
      const nickEl = document.getElementById('nxlNick');
      const bioEl = document.getElementById('nxlBio');
      if (nickEl) nickEl.value = draft.preferredName !== undefined ? draft.preferredName : (d.preferredName || (d.name ? d.name.split(' ')[0] : ''));
      if (bioEl) bioEl.value = draft.bio !== undefined ? draft.bio : (d.bio || '');
      if (typeof showToast === 'function') showToast('Resumed your registration quiz from where you left off.', 'info');
    } catch (err) {
      console.warn('Onboarding resume check notice:', err.message);
    }
  }

  let recovery401InProgress = false;

  function installGlobalAuth401Handler() {
    if (typeof window.fetch !== 'function' || window.__bnFetch401Hooked) return;
    window.__bnFetch401Hooked = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = async function (input, init) {
      const res = await origFetch(input, init);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const isApiCall = url.startsWith(API_BASE) || url.includes('/api/');
        const skipPaths = ['/auth/student/login', '/auth/librarian/login', '/auth/admin/login', '/auth/login', '/auth/student/google', '/auth/onboarding/status', '/auth/register-step2', '/auth/complete-onboarding', '/auth/logout'];
        const shouldSkip = skipPaths.some(p => url.includes(p));
        const hasSessionToken = Boolean(getAuthToken());
        if (res && res.status === 401 && isApiCall && !shouldSkip && hasSessionToken && !recovery401InProgress) {
          recovery401InProgress = true;
          let errMsg = '';
          try {
            const payload = typeof res.clone === 'function' ? await res.clone().json() : null;
            errMsg = (payload && payload.message) || '';
          } catch (e) { }
          resetClientToGuestState();
          const toastMsg = /suspend|unavailable/i.test(errMsg)
            ? 'This account is suspended or unavailable. Signed out.'
            : 'Your session expired or was signed out. Please sign in again.';
          if (typeof showToast === 'function') showToast(toastMsg, 'warning');
          if (typeof openModal === 'function') openModal('authModal');
          if (typeof window.nxaView === 'function') window.nxaView('ch');
          setTimeout(() => { recovery401InProgress = false; }, 1000);
        }
      } catch (e) { }
      return res;
    };
  }

  function runBridgeBoot() {
    installGlobalAuth401Handler();
    setupRealData();
    hookAuth();
    hookRentalBlockchain();
    hookEmailNotifications();
    initCampusPaymentSystem();
    if (typeof window.initGoogleAuth === 'function') window.initGoogleAuth();
    if (typeof window.updateNavProfile === 'function') window.updateNavProfile();
    if (typeof renderHomeHero === 'function') renderHomeHero();
    if (typeof renderHomeShelf === 'function') renderHomeShelf();
    if (typeof gxRender === 'function') gxRender();
    resumeOnboardingIfPending();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runBridgeBoot);
  } else {
    runBridgeBoot();
  }
})();
