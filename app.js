(() => {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = (cfg.RELAY_URL || "").replace(/\/$/, "");
  const GOOGLE_CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

  const SESSION_TOKEN_KEY = "ai_office_session_token";
  const SESSION_EMAIL_KEY = "ai_office_user_email";
  const MODE_KEY = "ai_office_meeting_mode";
  const TURNS_KEY = "ai_office_meeting_turns";
  const HIDDEN_BEFORE_KEY = "ai_office_hidden_before";

  let directiveTarget = "agent-room";
  let meetingMode = sessionStorage.getItem(MODE_KEY) === "meeting";
  let meetingTurns = Number(sessionStorage.getItem(TURNS_KEY) || "4");
  if (![4, 6, 8].includes(meetingTurns)) meetingTurns = 4;

  let hiddenBefore = sessionStorage.getItem(HIDDEN_BEFORE_KEY) || "";
  let prevHiddenBefore = "";
  let directiveTimer = null;
  let roomTimer = null;

  const loginScreen = document.getElementById("login-screen");
  const appScreen = document.getElementById("app-screen");
  const loginError = document.getElementById("login-error");
  const configHint = document.getElementById("config-hint");
  const userEmailEl = document.getElementById("user-email");

  const directiveInput = document.getElementById("directive-input");
  const directiveList = document.getElementById("directive-list");
  const chatFeed = document.getElementById("chat-feed");
  const roomStatus = document.getElementById("room-status");
  const roomInput = document.getElementById("room-input");
  const composerGuide = document.getElementById("composer-guide");
  const modeSingleBtn = document.getElementById("mode-single-btn");
  const modeMeetingBtn = document.getElementById("mode-meeting-btn");
  const turnPillsWrap = document.getElementById("turn-pills");
  const clearViewBtn = document.getElementById("room-clear-view-btn");
  const restoreViewBtn = document.getElementById("room-restore-view-btn");

  function getToken() {
    return localStorage.getItem(SESSION_TOKEN_KEY) || sessionStorage.getItem(SESSION_TOKEN_KEY) || "";
  }

  function logout(reason) {
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
    sessionStorage.removeItem(SESSION_EMAIL_KEY);
    localStorage.removeItem(SESSION_TOKEN_KEY);
    localStorage.removeItem(SESSION_EMAIL_KEY);
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    appScreen.classList.add("hidden");
    loginScreen.classList.remove("hidden");
    if (reason) {
      loginError.textContent = reason;
      loginError.classList.remove("hidden");
    }
  }

  async function apiFetch(path, options = {}) {
    const token = getToken();
    const headers = { ...(options.headers || {}) };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (options.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    const resp = await fetch(`${RELAY_URL}${path}`, { ...options, headers });
    if (resp.status === 401) {
      logout("세션이 만료되었습니다. 다시 로그인해 주세요.");
      throw new Error("Unauthorized");
    }
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(errText || `HTTP ${resp.status}`);
    }
    return resp.json();
  }

  function stripFirstTurnPrefix(message) {
    return message.replace(/^\[자동 회의\s+\d+\/\d+\]\s*/i, "").trim();
  }

  function formatSourceName(source) {
    return source === "pickle" ? "피클 AI" : "메타 뮤즈";
  }

  function updateComposerUI() {
    modeSingleBtn.classList.toggle("active", !meetingMode);
    modeMeetingBtn.classList.toggle("active", meetingMode);
    turnPillsWrap.classList.toggle("hidden", !meetingMode);

    document.querySelectorAll(".turn-pill").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.turns) === meetingTurns);
    });

    if (meetingMode) {
      composerGuide.textContent = `자동 회의 모드 (${meetingTurns}턴) · 메타 뮤즈와 피클 AI가 번갈아 회의합니다.`;
      roomInput.placeholder = `${meetingTurns}턴 자동 회의 주제를 입력하세요...`;
    } else {
      composerGuide.textContent = "메타 뮤즈에게 1회 질문을 보냅니다.";
      roomInput.placeholder = "메타 뮤즈에게 보낼 질문을 입력하세요...";
    }
  }

  async function loadDirectiveFeed() {
    try {
      const data = await apiFetch("/api/agent-chat/feed");
      const items = (data.items || []).filter((it) => (it.max_turns || 1) === 1).slice(-20).reverse();
      directiveList.innerHTML = "";

      const unackedDoneIds = items
        .filter((it) => it.status === "done" && !it.acked)
        .map((it) => it.id);
      if (unackedDoneIds.length > 0) {
        apiFetch("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ ids: unackedDoneIds }),
        }).catch(() => {});
      }

      if (items.length === 0) {
        directiveList.innerHTML = `<div class="directive-item">아직 보낸 1회 지시가 없습니다.</div>`;
        return;
      }

      for (const it of items) {
        const card = document.createElement("div");
        card.className = "directive-item";
        const statusLabel = it.status === "done" ? "답변 완료" : "대기 중";
        card.innerHTML = `
          <div class="directive-meta">
            <span>대상: ${formatSourceName(it.source)}</span>
            <span>${statusLabel}</span>
          </div>
          <div class="directive-q"></div>
          ${it.reply ? `<div class="directive-a"></div>` : ""}
        `;
        card.querySelector(".directive-q").textContent = it.message;
        if (it.reply) {
          card.querySelector(".directive-a").textContent = it.reply;
        }
        directiveList.appendChild(card);
      }
    } catch (_) {
      // handled in apiFetch
    }
  }

  async function loadRoomFeed() {
    try {
      const data = await apiFetch("/api/agent-chat/feed");
      const allItems = data.items || [];
      const items = hiddenBefore
        ? allItems.filter((it) => (it.created_at || "") > hiddenBefore)
        : allItems;

      chatFeed.innerHTML = "";
      let hasPending = false;
      let pendingTarget = "";

      for (const it of items) {
        const isMeeting = (it.max_turns || 1) >= 2;
        const turnIndex = it.turn_index || 1;
        const maxTurns = it.max_turns || 1;

        if (it.status === "pending") {
          hasPending = true;
          pendingTarget = formatSourceName(it.source);
        }

        if (turnIndex === 1) {
          const meRow = document.createElement("div");
          meRow.className = "msg-row me";
          const bubble = document.createElement("div");
          bubble.className = "bubble me";
          bubble.textContent = stripFirstTurnPrefix(it.message);
          if (isMeeting) {
            const meta = document.createElement("div");
            meta.className = "ai-header";
            meta.innerHTML = `<span class="turn-badge">회의 1/${maxTurns}</span>`;
            meRow.appendChild(meta);
          }
          meRow.appendChild(bubble);
          chatFeed.appendChild(meRow);
        } else {
          const badge = document.createElement("div");
          badge.className = "relay-badge";
          const stateText = it.status === "done" ? "전달 완료" : `${formatSourceName(it.source)}에게 전달 중`;
          badge.textContent = `🤝 회의 ${turnIndex}/${maxTurns} · ${stateText}`;
          chatFeed.appendChild(badge);
        }

        if (it.status === "done" && it.reply) {
          const isPickle = it.source === "pickle";
          const aiRow = document.createElement("div");
          aiRow.className = "msg-row ai";

          const header = document.createElement("div");
          header.className = "ai-header";
          header.innerHTML = `
            <span class="avatar ${isPickle ? "pickle" : "muse"}">${isPickle ? "ㄱ" : "M"}</span>
            <span>${formatSourceName(it.source)}</span>
            ${isMeeting ? `<span class="turn-badge">회의 ${turnIndex}/${maxTurns}</span>` : ""}
          `;

          const bubble = document.createElement("div");
          bubble.className = `bubble ${isPickle ? "pickle" : "muse"}`;
          bubble.textContent = it.reply;

          aiRow.appendChild(header);
          aiRow.appendChild(bubble);
          chatFeed.appendChild(aiRow);
        }
      }

      if (hasPending) {
        roomStatus.textContent = `${pendingTarget}의 다음 답변을 기다려요`;
      } else {
        roomStatus.textContent = "28초마다 동기화 중";
      }

      restoreViewBtn.classList.toggle("hidden", !hiddenBefore);
      chatFeed.scrollTop = chatFeed.scrollHeight;
    } catch (_) {
      // handled in apiFetch
    }
  }

  function enterApp() {
    loginScreen.classList.add("hidden");
    appScreen.classList.remove("hidden");
    userEmailEl.textContent = localStorage.getItem(SESSION_EMAIL_KEY) || sessionStorage.getItem(SESSION_EMAIL_KEY) || "";
    updateComposerUI();
    loadDirectiveFeed();
    loadRoomFeed();
    directiveTimer = setInterval(loadDirectiveFeed, 25000);
    roomTimer = setInterval(loadRoomFeed, 28000);
  }

  function initGoogleSignIn() {
    if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.includes("YOUR_GOOGLE_CLIENT_ID")) {
      configHint.textContent = "config.js에 GOOGLE_CLIENT_ID와 RELAY_URL을 먼저 입력해 주세요.";
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setTimeout(initGoogleSignIn, 300);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: async (response) => {
        loginError.classList.add("hidden");
        try {
          const resp = await fetch(`${RELAY_URL}/api/auth/google`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ credential: response.credential }),
          });
          if (!resp.ok) {
            const msg = await resp.text();
            throw new Error(msg || "로그인에 실패했습니다.");
          }
          const data = await resp.json();
          sessionStorage.setItem(SESSION_TOKEN_KEY, data.token);
          sessionStorage.setItem(SESSION_EMAIL_KEY, data.email || "");
          localStorage.setItem(SESSION_TOKEN_KEY, data.token);
          localStorage.setItem(SESSION_EMAIL_KEY, data.email || "");
          enterApp();
        } catch (err) {
          loginError.textContent = err.message || "Google 로그인 오류";
          loginError.classList.remove("hidden");
        }
      },
    });
    window.google.accounts.id.renderButton(document.getElementById("google-signin-btn"), {
      theme: "outline",
      size: "large",
      width: 280,
    });
  }

  // Event listeners
  document.getElementById("logout-btn").addEventListener("click", () => logout(""));

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`panel-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.querySelectorAll(".pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      directiveTarget = btn.dataset.target;
    });
  });

  document.getElementById("directive-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const message = directiveInput.value.trim();
    if (!message) return;
    directiveInput.value = "";
    await apiFetch("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message, source: directiveTarget, meeting_turns: 1 }),
    });
    await loadDirectiveFeed();
  });

  document.getElementById("refresh-directive-btn").addEventListener("click", loadDirectiveFeed);

  modeSingleBtn.addEventListener("click", () => {
    meetingMode = false;
    sessionStorage.setItem(MODE_KEY, "single");
    updateComposerUI();
  });

  modeMeetingBtn.addEventListener("click", () => {
    meetingMode = true;
    sessionStorage.setItem(MODE_KEY, "meeting");
    updateComposerUI();
  });

  document.querySelectorAll(".turn-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      meetingTurns = Number(btn.dataset.turns);
      sessionStorage.setItem(TURNS_KEY, String(meetingTurns));
      updateComposerUI();
    });
  });

  document.getElementById("room-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const message = roomInput.value.trim();
    if (!message) return;
    roomInput.value = "";
    await apiFetch("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({
        message,
        source: "agent-room",
        meeting_turns: meetingMode ? meetingTurns : 1,
      }),
    });
    await loadRoomFeed();
  });

  clearViewBtn.addEventListener("click", () => {
    prevHiddenBefore = hiddenBefore;
    hiddenBefore = new Date().toISOString();
    sessionStorage.setItem(HIDDEN_BEFORE_KEY, hiddenBefore);
    loadRoomFeed();
  });

  restoreViewBtn.addEventListener("click", () => {
    hiddenBefore = prevHiddenBefore;
    if (hiddenBefore) {
      sessionStorage.setItem(HIDDEN_BEFORE_KEY, hiddenBefore);
    } else {
      sessionStorage.removeItem(HIDDEN_BEFORE_KEY);
    }
    loadRoomFeed();
  });

  if (getToken()) {
    enterApp();
  } else {
    initGoogleSignIn();
  }
})();
