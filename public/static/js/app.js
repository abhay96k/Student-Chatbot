(function () {
  "use strict";

  var STORE_KEY = "aitm_helpdesk_chats";
  var LANG_KEY = "aitm_helpdesk_lang";

  // speech recognition locale for each language
  var SPEECH_LANG = { en: "en-IN", hi: "hi-IN", kn: "kn-IN", mr: "mr-IN" };

  var PLACEHOLDER = {
    en: "Type your question here",
    hi: "अपना प्रश्न यहाँ लिखें",
    kn: "ನಿಮ್ಮ ಪ್ರಶ್ನೆಯನ್ನು ಇಲ್ಲಿ ಬರೆಯಿರಿ",
    mr: "तुमचा प्रश्न इथे लिहा"
  };

  var QUICK = [
    ["Attendance", "What is the minimum attendance required for exams?"],
    ["Admissions", "Which documents are needed for admission?"],
    ["Scholarships", "How do I apply for a scholarship?"],
    ["Library", "What are the library timings and rules?"]
  ];

  var MAX_FILES = 5;
  var MAX_FILE_BYTES = 10 * 1024 * 1024;
  var DEFAULT_HINT = "Press Enter to send, Shift+Enter for a new line. Attach, paste, or drop images, PDFs & files.";

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    list: $("historyList"), msgs: $("messages"), input: $("input"), send: $("sendBtn"),
    title: $("chatTitle"), lang: $("language"), mic: $("micBtn"), hint: $("hint"),
    sidebar: $("sidebar"), scrim: $("scrim"), main: document.querySelector(".main"),
    attachBtn: $("attachBtn"), fileInput: $("fileInput"), preview: $("attachmentPreview"),
    lightbox: $("lightbox"), lightboxImg: $("lightboxImg"), lightboxClose: $("lightboxClose"),
    voiceModeBtn: $("voiceModeBtn"), voiceModal: $("voiceModal"), voiceClose: $("voiceClose"),
    voiceOrb: $("voiceOrb"), voiceStatus: $("voiceStatus"), voiceHeard: $("voiceHeard"),
    voiceReply: $("voiceReply"), wakeToggle: $("wakeToggle"), ttsToggle: $("ttsToggle"),
    stopSpeakBtn: $("stopSpeakBtn")
  };

  var chats = load();
  var activeId = null;
  var busy = false;
  var pendingAttachments = [];

  /* ---------- storage ---------- */
  function load() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; }
    catch (e) { return []; }
  }
  function compactAttachment(a) {
    return { name: a.name, mime_type: a.mime_type, size: a.size, thumbUrl: a.thumbUrl || "" };
  }
  function save() {
    try {
      var lean = chats.map(function (c) {
        return {
          id: c.id,
          title: c.title,
          updated: c.updated,
          messages: c.messages.map(function (m) {
            var copy = { role: m.role, content: m.content, time: m.time };
            if (m.error) copy.error = true;
            if (m.attachments && m.attachments.length) copy.attachments = m.attachments.map(compactAttachment);
            return copy;
          })
        };
      });
      localStorage.setItem(STORE_KEY, JSON.stringify(lean));
    } catch (e) { /* storage full or blocked */ }
  }
  function active() {
    return chats.find(function (c) { return c.id === activeId; });
  }

  /* ---------- helpers ---------- */
  function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  function fmtSize(bytes) {
    if (!bytes && bytes !== 0) return "";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }
  function fileExt(name) {
    var parts = (name || "").split(".");
    return parts.length > 1 ? parts.pop().slice(0, 5) : "FILE";
  }
  function showHint(msg, resetMs) {
    els.hint.textContent = msg;
    if (resetMs) {
      setTimeout(function () {
        if (els.hint.textContent === msg) els.hint.textContent = DEFAULT_HINT;
      }, resetMs);
    }
  }
  // very small formatter: **bold**, "-" / "1." lists, paragraphs
  function format(text) {
    var lines = esc(text).split(/\n/), out = [], list = null;
    function close() { if (list) { out.push("</" + list + ">"); list = null; } }
    lines.forEach(function (ln) {
      var b = ln.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      var ul = /^\s*[-*•]\s+(.*)/.exec(b), ol = /^\s*\d+[.)]\s+(.*)/.exec(b);
      if (ul) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push("<li>" + ul[1] + "</li>"); }
      else if (ol) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push("<li>" + ol[1] + "</li>"); }
      else if (b.trim()) { close(); out.push("<p>" + b + "</p>"); }
      else { close(); }
    });
    close();
    return out.join("");
  }

  /* ---------- rendering ---------- */
  function renderHistory() {
    els.list.innerHTML = "";
    if (!chats.length) {
      els.list.innerHTML = '<li class="empty">No conversations yet</li>';
      return;
    }
    chats.slice().sort(function (a, b) { return b.updated - a.updated; }).forEach(function (c) {
      var li = document.createElement("li");
      if (c.id === activeId) li.className = "active";
      li.innerHTML = '<span class="t">' + esc(c.title) + '</span><button class="del" title="Delete" aria-label="Delete conversation">&times;</button>';
      li.addEventListener("click", function () { openChat(c.id); closeMenu(); });
      li.querySelector(".del").addEventListener("click", function (e) {
        e.stopPropagation();
        if (!confirm("Delete this conversation?")) return;
        chats = chats.filter(function (x) { return x.id !== c.id; });
        save();
        if (activeId === c.id) newChat(); else renderHistory();
      });
      els.list.appendChild(li);
    });
  }

  function addBubble(role, text, ts, isError, attachments) {
    var row = document.createElement("div");
    row.className = "row " + role;
    var b = document.createElement("div");
    b.className = "bubble" + (isError ? " error" : "");
    if (attachments && attachments.length) {
      var attWrap = document.createElement("div");
      attWrap.className = "bubble-atts";
      attachments.forEach(function (a) {
        var imgSrc = a.previewUrl || a.thumbUrl;
        if (a.mime_type && a.mime_type.indexOf("image/") === 0 && imgSrc) {
          var img = document.createElement("img");
          img.className = "bubble-img";
          img.src = imgSrc;
          img.alt = a.name || "Attached image";
          img.title = a.name || "Click to enlarge";
          img.addEventListener("click", function () {
            els.lightboxImg.src = imgSrc;
            els.lightbox.hidden = false;
          });
          attWrap.appendChild(img);
        } else {
          var chip = document.createElement("div");
          chip.className = "bubble-file";
          chip.innerHTML = '<span class="bubble-file-ext">' + esc(fileExt(a.name)) + '</span>' +
            '<span>' + esc(a.name || "file") + '</span>' +
            (a.size ? '<span class="bubble-file-size">(' + esc(fmtSize(a.size)) + ')</span>' : "");
          attWrap.appendChild(chip);
        }
      });
      b.appendChild(attWrap);
    }
    if (text) {
      var body = document.createElement("div");
      body.innerHTML = (role === "assistant" ? format(text) : "<p>" + esc(text).replace(/\n/g, "<br>") + "</p>");
      b.appendChild(body);
    }
    if (ts) {
      var m = document.createElement("div");
      m.className = "meta";
      m.textContent = fmtTime(ts);
      b.appendChild(m);
    }
    row.appendChild(b);
    els.msgs.appendChild(row);
    els.msgs.scrollTop = els.msgs.scrollHeight;
    return row;
  }

  function renderWelcome() {
    var w = document.createElement("div");
    w.className = "welcome";
    w.innerHTML = "<h2>How can we help you today?</h2><p>Ask about admissions, attendance, exams, fees, scholarships, hostel, library or placements.</p>";
    var grid = document.createElement("div");
    grid.className = "quick";
    QUICK.forEach(function (q) {
      var btn = document.createElement("button");
      btn.innerHTML = "<small>" + q[0] + "</small>" + esc(q[1]);
      btn.addEventListener("click", function () { sendMessage(q[1]); });
      grid.appendChild(btn);
    });
    w.appendChild(grid);
    els.msgs.appendChild(w);
  }

  function renderChat() {
    var c = active();
    els.msgs.innerHTML = "";
    els.title.textContent = c ? c.title : "New conversation";
    if (!c || !c.messages.length) { renderWelcome(); return; }
    c.messages.forEach(function (m) { addBubble(m.role, m.content, m.time, m.error, m.attachments); });
  }

  /* ---------- attachments ---------- */
  function renderAttachmentPreview() {
    els.preview.innerHTML = "";
    els.preview.hidden = !pendingAttachments.length;
    pendingAttachments.forEach(function (a, idx) {
      var chip = document.createElement("div");
      chip.className = "att-chip";
      if (a.previewUrl) {
        var img = document.createElement("img");
        img.className = "att-thumb";
        img.src = a.previewUrl;
        img.alt = a.name;
        chip.appendChild(img);
      } else {
        var badge = document.createElement("div");
        badge.className = "att-badge";
        badge.textContent = fileExt(a.name);
        chip.appendChild(badge);
      }
      var info = document.createElement("div");
      info.className = "att-info";
      info.innerHTML = '<div class="att-name">' + esc(a.name) + '</div><div class="att-size">' + esc(fmtSize(a.size)) + '</div>';
      chip.appendChild(info);

      var rm = document.createElement("button");
      rm.className = "att-remove";
      rm.type = "button";
      rm.title = "Remove";
      rm.setAttribute("aria-label", "Remove " + a.name);
      rm.innerHTML = "&times;";
      rm.addEventListener("click", function () {
        pendingAttachments.splice(idx, 1);
        renderAttachmentPreview();
      });
      chip.appendChild(rm);
      els.preview.appendChild(chip);
    });
  }

  function makeThumb(dataUrl) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var maxDim = 260;
          var w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w >= h) { h = Math.round(h * maxDim / w); w = maxDim; }
            else { w = Math.round(w * maxDim / h); h = maxDim; }
          }
          var canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", 0.72));
        } catch (e) { resolve(""); }
      };
      img.onerror = function () { resolve(""); };
      img.src = dataUrl;
    });
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    files.forEach(function (file) {
      if (pendingAttachments.length >= MAX_FILES) {
        showHint("You can attach up to " + MAX_FILES + " files per message.", 4000);
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        showHint('"' + file.name + '" is larger than 10 MB.', 4000);
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        var dataUrl = String(reader.result || "");
        var comma = dataUrl.indexOf(",");
        var b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
        var mime = file.type || "application/octet-stream";
        var item = {
          name: file.name || "attachment",
          mime_type: mime,
          size: file.size,
          data: b64,
          previewUrl: mime.indexOf("image/") === 0 ? dataUrl : "",
          thumbUrl: ""
        };
        if (pendingAttachments.length >= MAX_FILES) return;
        pendingAttachments.push(item);
        renderAttachmentPreview();
        if (item.previewUrl) {
          makeThumb(dataUrl).then(function (t) { item.thumbUrl = t; });
        }
      };
      reader.readAsDataURL(file);
    });
  }

  /* ---------- chat management ---------- */
  function newChat() {
    activeId = null;
    renderChat();
    renderHistory();
    els.input.focus();
  }
  function openChat(id) {
    activeId = id;
    renderChat();
    renderHistory();
  }

  /* ---------- sending ---------- */
  function sendMessage(text) {
    text = (text || "").trim();
    var atts = pendingAttachments.slice();
    if ((!text && !atts.length) || busy) return Promise.resolve({ ok: false, error: "Busy or empty." });

    pendingAttachments = [];
    renderAttachmentPreview();

    var c = active();
    var fallbackTitle = atts.length ? atts[0].name : "New conversation";
    var titleText = text || fallbackTitle;
    if (!c) {
      c = { id: "c" + Date.now(), title: titleText.length > 40 ? titleText.slice(0, 40) + "…" : titleText, updated: Date.now(), messages: [] };
      chats.push(c);
      activeId = c.id;
      els.msgs.innerHTML = "";
      els.title.textContent = c.title;
    }
    var userMsg = { role: "user", content: text, time: Date.now() };
    if (atts.length) userMsg.attachments = atts;
    c.messages.push(userMsg);
    c.updated = Date.now();
    save();
    renderHistory();
    addBubble("user", text, userMsg.time, false, atts);

    els.input.value = "";
    autosize();
    setBusy(true);

    var typing = document.createElement("div");
    typing.className = "row assistant";
    typing.innerHTML = '<div class="bubble typing"><span></span><span></span><span></span></div>';
    els.msgs.appendChild(typing);
    els.msgs.scrollTop = els.msgs.scrollHeight;

    var payload = c.messages.filter(function (m) { return !m.error; }).map(function (m) {
      var item = { role: m.role, content: m.content || "" };
      if (m.attachments && m.attachments.length) {
        var liveAtts = m.attachments.filter(function (a) { return !!a.data; }).map(function (a) {
          return { name: a.name, mime_type: a.mime_type, data: a.data };
        });
        if (liveAtts.length) {
          item.attachments = liveAtts;
        } else {
          var names = m.attachments.map(function (a) { return a.name; }).join(", ");
          item.content = (item.content ? item.content + "\n" : "") + "[Previously attached: " + names + "]";
        }
      }
      return item;
    });

    return fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: payload, language: els.lang.value })
    })
      .then(function (r) {
        return r.text().then(function (raw) {
          var j = {};
          try { j = JSON.parse(raw); } catch (e) { /* non-JSON error body */ }
          if (r.status === 413 && !j.error) {
            j.error = "Attached files are too large for this server (try under 3 MB total).";
          }
          return { ok: r.ok, body: j };
        });
      })
      .then(function (res) {
        typing.remove();
        var msg;
        if (res.ok && res.body.reply) {
          msg = { role: "assistant", content: res.body.reply, time: Date.now() };
        } else {
          msg = { role: "assistant", content: res.body.error || "Something went wrong.", time: Date.now(), error: true };
        }
        c.messages.push(msg);
        c.updated = Date.now();
        save();
        addBubble(msg.role, msg.content, msg.time, msg.error);
        setBusy(false);
        renderHistory();
        return { ok: !msg.error, reply: msg.content };
      })
      .catch(function () {
        typing.remove();
        var errText = "Could not reach the server. Check that the app is running.";
        addBubble("assistant", errText, Date.now(), true);
        setBusy(false);
        renderHistory();
        return { ok: false, reply: errText };
      });
  }

  function setBusy(v) {
    busy = v;
    els.send.disabled = v;
  }

  function autosize() {
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 140) + "px";
  }

  /* ---------- clear / download ---------- */
  $("clearBtn").addEventListener("click", function () {
    var c = active();
    if (!c || !c.messages.length) return;
    if (!confirm("Clear all messages in this conversation?")) return;
    c.messages = [];
    c.title = "New conversation";
    c.updated = Date.now();
    save();
    renderChat();
    renderHistory();
  });

  $("downloadBtn").addEventListener("click", function () {
    var c = active();
    if (!c || !c.messages.length) { alert("There is nothing to download yet."); return; }
    var lines = [
      "AITM Student Help Desk - chat transcript",
      "Conversation: " + c.title,
      "Saved on: " + new Date().toLocaleString(),
      "------------------------------------------",
      ""
    ];
    c.messages.forEach(function (m) {
      lines.push("[" + new Date(m.time).toLocaleString() + "] " + (m.role === "user" ? "Student" : "Help Desk") + ":");
      if (m.attachments && m.attachments.length) {
        lines.push("[Attachments: " + m.attachments.map(function (a) { return a.name; }).join(", ") + "]");
      }
      if (m.content) lines.push(m.content);
      lines.push("");
    });
    var blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "chat-" + new Date().toISOString().slice(0, 10) + ".txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });

  /* ---------- voice input & voice assistant ---------- */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var rec = null, listening = false;
  var vaRec = null, vaOpen = false, vaState = "idle", vaMode = "wake", vaKeepAlive = false;
  var WAKE_RE = /\b(?:hey|hi|ok|okay)\s+(?:aitm|a\.?\s*i\.?\s*t\.?\s*m\.?|itm|item|atm|assistant|campus)\b[,.:!?\s]*/i;
  var audioCtx = null;

  function playTone(freq1, freq2) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();
      var now = audioCtx.currentTime;
      [freq1, freq2].forEach(function (f, idx) {
        if (!f) return;
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.001, now + idx * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.12, now + idx * 0.09 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.16);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.09);
        osc.stop(now + idx * 0.09 + 0.17);
      });
    } catch (e) { /* audio blocked */ }
  }

  function setVoiceState(state, statusText) {
    vaState = state;
    els.voiceOrb.setAttribute("data-state", state);
    if (statusText !== undefined) els.voiceStatus.textContent = statusText;
    els.stopSpeakBtn.hidden = state !== "speaking";
    els.voiceModeBtn.classList.toggle("active", vaOpen || vaKeepAlive);
  }

  function cleanForSpeech(text) {
    return (text || "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/[*_`#]/g, "")
      .replace(/^\s*[-•]\s+/gm, "")
      .replace(/\n+/g, ". ");
  }

  function stopSpeaking() {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    els.stopSpeakBtn.hidden = true;
  }

  function speakText(text) {
    return new Promise(function (resolve) {
      if (!("speechSynthesis" in window) || !els.ttsToggle.checked) {
        resolve();
        return;
      }
      stopSpeaking();
      var clean = cleanForSpeech(text);
      if (!clean) { resolve(); return; }
      var u = new SpeechSynthesisUtterance(clean);
      var targetLang = SPEECH_LANG[els.lang.value] || "en-IN";
      u.lang = targetLang;
      var voices = window.speechSynthesis.getVoices() || [];
      var match = voices.find(function (v) { return v.lang === targetLang; }) ||
        voices.find(function (v) { return v.lang.indexOf(targetLang.split("-")[0]) === 0; });
      if (match) u.voice = match;
      u.rate = 1.02;
      setVoiceState("speaking", "Speaking...");
      u.onend = function () { resolve(); };
      u.onerror = function () { resolve(); };
      window.speechSynthesis.speak(u);
    });
  }

  function stopVaRecognition() {
    vaKeepAlive = false;
    if (vaRec) {
      try { vaRec.abort(); } catch (e) { }
      vaRec = null;
    }
  }

  function handleVaQuery(queryText) {
    queryText = (queryText || "").trim();
    if (!queryText) {
      if (vaOpen && els.wakeToggle.checked) startVaRecognition("wake");
      else setVoiceState("idle", "Tap the orb to start talking");
      return;
    }
    vaKeepAlive = false;
    if (vaRec) {
      try { vaRec.abort(); } catch (e) { }
      vaRec = null;
    }
    els.voiceHeard.textContent = '"' + queryText + '"';
    els.voiceReply.hidden = true;
    setVoiceState("thinking", "Thinking...");
    sendMessage(queryText).then(function (res) {
      var replyText = res && res.reply ? res.reply : "Sorry, I could not get a response.";
      els.voiceReply.textContent = cleanForSpeech(replyText);
      els.voiceReply.hidden = false;
      return speakText(replyText);
    }).then(function () {
      if (!vaOpen) {
        setVoiceState("idle", "Tap the orb to start talking");
        return;
      }
      if (els.wakeToggle.checked) {
        setTimeout(function () {
          if (vaOpen && els.wakeToggle.checked) startVaRecognition("wake");
        }, 250);
      } else {
        setVoiceState("idle", "Tap the orb to ask another question");
      }
    });
  }

  function startVaRecognition(mode) {
    if (!SR) {
      setVoiceState("idle", "Voice recognition is not supported in this browser. Try Chrome or Edge.");
      return;
    }
    if (listening && rec) { try { rec.stop(); } catch (e) { } }
    stopSpeaking();
    if (vaRec) {
      try { vaRec.abort(); } catch (e) { }
      vaRec = null;
    }
    vaMode = mode;
    vaKeepAlive = true;
    var r = new SR();
    vaRec = r;
    r.lang = SPEECH_LANG[els.lang.value] || "en-IN";
    r.interimResults = true;
    r.continuous = mode === "wake";

    if (mode === "wake") {
      setVoiceState("wake", 'Listening for "Hey AITM"...');
    } else {
      setVoiceState("listening", "Listening... Speak your question");
    }

    r.onresult = function (e) {
      if (vaRec !== r) return;
      var latest = "";
      var isFinal = false;
      for (var i = e.resultIndex; i < e.results.length; i++) {
        latest += e.results[i][0].transcript;
        if (e.results[i].isFinal) isFinal = true;
      }
      latest = latest.trim();
      if (!latest) return;

      if (vaMode === "wake") {
        var m = WAKE_RE.exec(latest);
        if (m) {
          var after = latest.slice(m.index + m[0].length).trim();
          els.voiceHeard.textContent = after ? '"' + after + '"' : '"Hey AITM..."';
          if (isFinal) {
            playTone(587, 880);
            if (after.length >= 2) {
              handleVaQuery(after);
            } else {
              startVaRecognition("active");
            }
          }
        }
      } else {
        els.voiceHeard.textContent = '"' + latest + '"';
        if (isFinal) {
          playTone(660, 0);
          handleVaQuery(latest);
        }
      }
    };

    r.onerror = function (e) {
      if (vaRec !== r) return;
      if (e.error === "not-allowed") {
        vaKeepAlive = false;
        setVoiceState("idle", "Microphone permission was blocked. Allow mic access in your browser.");
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        setVoiceState("idle", "Voice error: " + e.error);
        vaKeepAlive = false;
      }
    };

    r.onend = function () {
      if (vaRec !== r) return;
      vaRec = null;
      if (vaKeepAlive && vaOpen) {
        setTimeout(function () {
          if (vaKeepAlive && vaOpen) startVaRecognition(vaMode);
        }, 200);
      } else if (vaState === "listening" || vaState === "wake") {
        setVoiceState("idle", "Tap the orb to start talking");
      }
    };

    try {
      r.start();
    } catch (e) {
      setVoiceState("idle", "Could not start microphone. Tap the orb to try again.");
      vaKeepAlive = false;
    }
  }

  function openVoiceModal() {
    vaOpen = true;
    els.voiceModal.hidden = false;
    els.voiceHeard.textContent = "";
    els.voiceReply.hidden = true;
    if (!SR) {
      setVoiceState("idle", "Voice recognition requires Chrome or Edge.");
      return;
    }
    if (els.wakeToggle.checked) {
      startVaRecognition("wake");
    } else {
      playTone(587, 880);
      startVaRecognition("active");
    }
  }

  function closeVoiceModal() {
    vaOpen = false;
    stopVaRecognition();
    stopSpeaking();
    els.voiceModal.hidden = true;
    setVoiceState("idle", "Tap the orb to start talking");
  }

  els.voiceModeBtn.addEventListener("click", openVoiceModal);
  els.voiceClose.addEventListener("click", closeVoiceModal);
  els.voiceModal.addEventListener("click", function (e) {
    if (e.target === els.voiceModal) closeVoiceModal();
  });
  els.voiceOrb.addEventListener("click", function () {
    if (vaState === "speaking") {
      stopSpeaking();
      if (els.wakeToggle.checked) startVaRecognition("wake");
      else setVoiceState("idle", "Tap the orb to start talking");
      return;
    }
    if (vaState === "listening") {
      stopVaRecognition();
      setVoiceState("idle", "Tap the orb to start talking");
      return;
    }
    if (vaState === "thinking") return;
    playTone(587, 880);
    startVaRecognition("active");
  });
  els.wakeToggle.addEventListener("change", function () {
    if (!vaOpen || vaState === "thinking" || vaState === "speaking") return;
    if (els.wakeToggle.checked) {
      startVaRecognition("wake");
    } else {
      stopVaRecognition();
      setVoiceState("idle", "Tap the orb to start talking");
    }
  });
  els.stopSpeakBtn.addEventListener("click", function () {
    stopSpeaking();
    if (vaOpen && els.wakeToggle.checked) startVaRecognition("wake");
    else setVoiceState("idle", "Tap the orb to start talking");
  });

  if (!SR) {
    els.mic.style.display = "none";
  } else {
    els.mic.addEventListener("click", function () {
      if (listening) { rec.stop(); return; }
      rec = new SR();
      rec.lang = SPEECH_LANG[els.lang.value] || "en-IN";
      rec.interimResults = true;
      rec.continuous = false;
      var base = els.input.value;
      rec.onstart = function () { listening = true; els.mic.classList.add("listening"); els.hint.textContent = "Listening..."; };
      rec.onresult = function (e) {
        var t = "";
        for (var i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
        els.input.value = (base ? base + " " : "") + t;
        autosize();
      };
      rec.onerror = function (e) {
        els.hint.textContent = e.error === "not-allowed" ? "Microphone permission was blocked." : "Voice input error: " + e.error;
      };
      rec.onend = function () {
        listening = false;
        els.mic.classList.remove("listening");
        if (els.hint.textContent === "Listening...") els.hint.textContent = DEFAULT_HINT;
        els.input.focus();
      };
      rec.start();
    });
  }

  /* ---------- language ---------- */
  var savedLang = localStorage.getItem(LANG_KEY);
  if (savedLang && PLACEHOLDER[savedLang]) els.lang.value = savedLang;
  function applyLang() {
    els.input.placeholder = PLACEHOLDER[els.lang.value] || PLACEHOLDER.en;
    try { localStorage.setItem(LANG_KEY, els.lang.value); } catch (e) { }
  }
  els.lang.addEventListener("change", applyLang);
  applyLang();

  /* ---------- wiring ---------- */
  els.attachBtn.addEventListener("click", function () { els.fileInput.click(); });
  els.fileInput.addEventListener("change", function () {
    addFiles(els.fileInput.files);
    els.fileInput.value = "";
  });
  els.input.addEventListener("paste", function (e) {
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    var files = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        var f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });
  els.main.addEventListener("dragover", function (e) {
    if (e.dataTransfer && e.dataTransfer.types && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") !== -1) {
      e.preventDefault();
      els.main.classList.add("drag-over");
    }
  });
  els.main.addEventListener("dragleave", function (e) {
    if (!els.main.contains(e.relatedTarget)) els.main.classList.remove("drag-over");
  });
  els.main.addEventListener("drop", function (e) {
    els.main.classList.remove("drag-over");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      addFiles(e.dataTransfer.files);
    }
  });
  els.lightboxClose.addEventListener("click", function () { els.lightbox.hidden = true; });
  els.lightbox.addEventListener("click", function (e) {
    if (e.target === els.lightbox) els.lightbox.hidden = true;
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      if (!els.lightbox.hidden) els.lightbox.hidden = true;
      if (vaOpen) closeVoiceModal();
    }
  });

  els.send.addEventListener("click", function () { sendMessage(els.input.value); });
  els.input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(els.input.value); }
  });
  els.input.addEventListener("input", autosize);
  $("newChat").addEventListener("click", function () { newChat(); closeMenu(); });

  function closeMenu() { els.sidebar.classList.remove("open"); els.scrim.classList.remove("show"); }
  $("menuBtn").addEventListener("click", function () { els.sidebar.classList.add("open"); els.scrim.classList.add("show"); });
  els.scrim.addEventListener("click", closeMenu);

  // start on the most recent conversation, if any
  if (chats.length) {
    activeId = chats.slice().sort(function (a, b) { return b.updated - a.updated; })[0].id;
  }
  renderChat();
  renderHistory();
})();
